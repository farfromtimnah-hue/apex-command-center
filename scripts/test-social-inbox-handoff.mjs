// Apex Social Inbox: hand off, quick buttons, alert, calm look, real logos. Written BEFORE the code.
// Real routes, real migration on in-memory SQLite, real page script. No network, no Meta.
//
//   node scripts/test-social-inbox-handoff.mjs
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { handleBsSocialInbox } from "../worker/social-inbox-routes.mjs";

const here = (p) => new URL("../" + p, import.meta.url);
const read = (p) => readFileSync(here(p), "utf8");
const out = console.log.bind(console);
const logged = [];
for (const k of ["log", "error", "warn", "info", "debug"]) { console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }; }
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const slice = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); } return src.slice(i, j); };

const T0 = Date.parse("2026-12-29T15:00:00Z"), DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const migrationPath = "migrations/social_inbox_handoff.sql";
const handoffSql = existsSync(here(migrationPath)) ? read(migrationPath) : "";

function makeEnv(opts) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(read("migrations/social_stats.sql"));
  raw.exec(read("migrations/social_meta_layer.sql"));
  raw.exec(read("migrations/social_inbox.sql"));
  if (!(opts && opts.noHandoff)) { raw.exec(handoffSql); }
  raw.exec("CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT, language TEXT, display_name TEXT)");
  raw.exec("INSERT INTO users VALUES ('alice@x.test','alice','en','Pra. Alice'),('rafa@x.test','rafa','pt','Pr. Rafa'),('nicole@x.test','developer','en','Nicole'),('owner@x.test','client',NULL,'Owner Client'),('other@x.test','seller','en','Seller')");
  raw.exec("UPDATE social_connection SET state = 'connected', webhook_subscribed = 1 WHERE network IN ('facebook','instagram')");
  const add = (id, key, lang, status) => raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, language, customer_key, customer_name, status, unread_count, last_message_at, last_preview, window_expires_at) VALUES ('" + id + "','apex','apex-instagram-en','instagram','" + lang + "','" + key + "','Person " + key + "','" + (status || "open") + "',2,'" + iso(T0) + "','hello " + key + "','" + iso(T0 + DAY) + "')");
  add("c1", "k1", "en"); add("c2", "k2", "pt"); add("c3", "k3", "en", "done");
  raw.exec("INSERT INTO social_connection (id, business_id, network, account_key, name, account_id, state) VALUES ('client-x-fb','client-x','facebook','pt','Client Page','777','connected')");
  raw.exec("INSERT INTO social_inbox_conversation (id, business_id, connection_id, network, customer_key, last_message_at, unread_count) VALUES ('cx1','client-x','client-x-fb','facebook','z1','" + iso(T0) + "',5)");
  const DB = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => { binds = b.map((x) => { if (x === undefined) { throw new Error("undefined bound"); } return x; }); return stmt; },
        first: async () => raw.prepare(sql).get(...binds) || null,
        all: async () => ({ results: raw.prepare(sql).all(...binds) }),
        run: async () => { const r = raw.prepare(sql).run(...binds); return { success: true, meta: { changes: Number(r.changes) } }; }
      };
      return stmt;
    },
    batch: async (list) => { const o = []; for (const s of list) { o.push(await s.run()); } return o; }
  };
  return { raw, DB, SOCIAL_INBOX_ENABLED: "1", SOCIAL_META_INBOX_TOKEN: "TOK-FAKE" };
}
const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
const conv = (env, id) => rows(env, "SELECT * FROM social_inbox_conversation WHERE id = ?", id)[0];

const bsStaff = (u) => !!u && ["alice", "rafa", "developer"].includes(u.role);
function harness(env) {
  const h = { user: { role: "developer", email: "nicole@x.test" }, fetched: [] };
  h.deps = {
    fetch: async (u) => { h.fetched.push(String(u)); throw new Error("no network in tests"); },
    open: async () => "T", notify: async () => {}, push: async () => ({ sent: 0 }), quiet: () => ({ quiet: false, resumeMs: 0 }), now: () => T0 + 60000,
    authenticate: async () => h.user, bsIsStaff: bsStaff, actorName: (u) => "Admin " + u.role,
    jsonOk: (o) => ({ status: 200, body: o }), jsonErr: (m, s) => ({ status: s, body: { error: m } }),
    jsonErr2: (pt, en, s, extra) => ({ status: s, body: Object.assign({ error: en, error_pt: pt, error_en: en }, extra || {}) })
  };
  h.call = (action, body, query) => handleBsSocialInbox({ url: "https://x/api/bs/social/inbox" + (query ? "?" + query : "") + (query ? "&" : "?") + "business_id=client-x", json: async () => body }, env, action, h.deps);
  h.as = (email, role) => { h.user = { role, email }; };
  return h;
}
const NICOLE = ["nicole@x.test", "developer"], ALICE = ["alice@x.test", "alice"], RAFA = ["rafa@x.test", "rafa"];

try {
  // ============ the migration =============================================================
  {
    t("the migration file exists", handoffSql.length > 100, true);
    const body = handoffSql.replace(/--.*$/gm, "");
    const cols = ["handoff_note", "handoff_label", "handoff_by", "handoff_at", "handoff_seen"];
    t("it only adds the five columns to social_inbox_conversation (no DROP, UPDATE, DELETE, CREATE)", [cols.every((c) => new RegExp("ALTER TABLE social_inbox_conversation ADD COLUMN " + c + "\\b").test(body)), /\b(DROP|DELETE|UPDATE|REPLACE|CREATE)\b/i.test(body), (body.match(/ALTER TABLE/g) || []).length], [true, false, 5]);
    t("the header carries the apply command and says it is not applied by a build", [handoffSql.includes("CLOUDFLARE_ACCOUNT_ID=b52dcd8983e33e42355f98649193e20c npx wrangler d1 execute apex-command-center --remote --file migrations/social_inbox_handoff.sql"), /social-inbox-handoff-columns-check/.test(handoffSql)], [true, true]);
    const env = makeEnv();
    t("it runs on a database that has the inbox tables", rows(env, "PRAGMA table_info(social_inbox_conversation)").map((c) => c.name).filter((n) => n.startsWith("handoff_")).sort(), cols.slice().sort());
    t("handoff_seen starts at 0, the rest empty", (() => { const c = conv(env, "c1"); return [c.handoff_seen, c.handoff_by, c.handoff_note, c.handoff_label, c.handoff_at]; })(), [0, null, null, null, null]);
    const chk = await import("./social-inbox-handoff-columns-check.mjs").catch(() => null);
    t("the rerun check script exists", !!chk, true);
    if (chk) {
      const have = rows(env, "PRAGMA table_info(social_inbox_conversation)");
      t("check script: all columns present prints nothing; a bare table prints all five", [chk.missingAlterLines(have, handoffSql).length, chk.missingAlterLines(have.filter((c) => !c.name.startsWith("handoff_")), handoffSql).length, chk.missingAlterLines(have.filter((c) => c.name !== "handoff_by"), handoffSql).length], [0, 5, 1]);
    }
  }

  // ============ before the migration is applied: fail soft ================================
  {
    const env = makeEnv({ noHandoff: true }), h = harness(env);
    const r = await h.call("handoff", { conversation_id: "c1", to: "alice@x.test" });
    t("handoff before the migration: 503 with a clear message, not a crash", [r.status, r.body.available, r.body.handoff, typeof r.body.error_en, typeof r.body.error_pt], [503, false, false, "string", "string"]);
    t("handoff-clear before the migration: the same", (await h.call("handoff-clear", { conversation_id: "c1" })).status, 503);
    t("nothing was written or audited", [rows(env, "SELECT COUNT(*) n FROM social_inbox_audit")[0].n, conv(env, "c1").assigned_to], [0, null]);
    const l = await h.call("list", null);
    t("the list still works and says hand off is not ready; for_me_count 0", [l.status, l.body.handoff_ready, l.body.for_me_count, l.body.conversations.length], [200, false, 0, 3]);
    t("status=forme before the migration falls back to assigned to me, no crash", (await h.call("list", null, "status=forme")).status, 200);
    const a = await h.call("assign", { conversation_id: "c1" });
    t("Assign to me still works before the migration", [a.status, conv(env, "c1").assigned_to], [200, "nicole@x.test"]);
  }

  // ============ who may call ==============================================================
  {
    const env = makeEnv(), h = harness(env);
    for (const [action, body] of [["handoff", { conversation_id: "c1", to: "alice@x.test" }], ["handoff-clear", { conversation_id: "c1" }]]) {
      h.user = null;
      const a = (await h.call(action, body)).status;
      const got = [];
      for (const role of ["client", "seller", "affiliate", "vault-service"]) { h.user = { role, client_id: "t", email: "x@x.test" }; got.push((await h.call(action, body)).status); }
      t(action + ": signed out 401; client, salesperson, affiliate, vault 403", [a, got], [401, [403, 403, 403, 403]]);
    }
    t("a refused caller changed nothing", [conv(env, "c1").assigned_to, rows(env, "SELECT COUNT(*) n FROM social_inbox_audit")[0].n], [null, 0]);
  }

  // ============ hand off ==================================================================
  {
    const env = makeEnv(), h = harness(env);
    h.as(...NICOLE);
    const before = conv(env, "c3");   // a done conversation
    const r = await h.call("handoff", { conversation_id: "c3", to: "Alice@X.test", note: "  Needs a price check\nplease  ", label: "needs_reply" });
    const c = conv(env, "c3");
    t("hand off answers 200 and the row is for Alice with note, label, who, when, not seen", [r.status, c.assigned_to, c.handoff_note, c.handoff_label, c.handoff_by, c.handoff_at, c.handoff_seen], [200, "alice@x.test", "Needs a price check please", "needs_reply", "nicole@x.test", iso(T0 + 60000), 0]);
    t("open or done status is untouched, and so is the unread count", [c.status, c.unread_count, before.status, before.unread_count], ["done", 2, "done", 2]);
    t("the answer carries the pending hand off", [r.body.conversation.assigned_to, r.body.conversation.handoff_pending, r.body.conversation.handoff_by, r.body.conversation.handoff_label, r.body.conversation.handoff_note], ["alice@x.test", true, "nicole@x.test", "needs_reply", "Needs a price check please"]);
    t("audit: one row, actor, action handoff, conversation id, time; no text column", [rows(env, "SELECT actor, action, conversation_id, at, business_id FROM social_inbox_audit WHERE action = 'handoff'"), rows(env, "PRAGMA table_info(social_inbox_audit)").map((x) => x.name).filter((n) => /text|body|note|preview|message/i.test(n))], [[{ actor: "nicole@x.test", action: "handoff", conversation_id: "c3", at: iso(T0 + 60000), business_id: "apex" }], []]);
    t("the note text is not in the audit table at all", JSON.stringify(rows(env, "SELECT * FROM social_inbox_audit")).includes("price check"), false);
    t("no reply, no outward call, no message row written", [h.fetched.length, rows(env, "SELECT COUNT(*) n FROM social_inbox_message")[0].n], [0, 0]);
    // validation
    const bad = async (label, body) => t("refused: " + label, [(await h.call("handoff", Object.assign({ conversation_id: "c1" }, body))).status, conv(env, "c1").assigned_to], [400, null]);
    await bad("to myself (use Assign to me)", { to: "nicole@x.test" });
    await bad("a client user", { to: "owner@x.test" });
    await bad("a salesperson user", { to: "other@x.test" });
    await bad("an email that is no user", { to: "ghost@x.test" });
    await bad("no person", {});
    await bad("a person that is not text", { to: 5 });
    await bad("a note over 200 characters", { to: "alice@x.test", note: "x".repeat(201) });
    await bad("a note that is not text", { to: "alice@x.test", note: { a: 1 } });
    await bad("an unknown label", { to: "alice@x.test", label: "urgent" });
    t("a note of exactly 200 characters, and no note or label, are fine", [(await h.call("handoff", { conversation_id: "c1", to: "alice@x.test", note: "y".repeat(200) })).status, conv(env, "c1").handoff_note.length, (await h.call("handoff", { conversation_id: "c2", to: "rafa@x.test" })).status, conv(env, "c2").handoff_note, conv(env, "c2").handoff_label], [200, 200, 200, null, null]);
    t("200 emoji count as 200 characters, 201 are refused", [(await h.call("handoff", { conversation_id: "c1", to: "alice@x.test", note: "😀".repeat(200) })).status, (await h.call("handoff", { conversation_id: "c1", to: "alice@x.test", note: "😀".repeat(201) })).status], [200, 400]);
    t("control characters in a note become spaces", (await h.call("handoff", { conversation_id: "c1", to: "alice@x.test", note: "a\u0000b\u0007c" })).status === 200 && conv(env, "c1").handoff_note, "a b c");
    // tenant wall
    t("another business's conversation: 404, nothing changed", [(await h.call("handoff", { conversation_id: "cx1", to: "alice@x.test" })).status, conv(env, "cx1").assigned_to, (await h.call("handoff-clear", { conversation_id: "cx1" })).status], [404, null, 404]);
    t("a bad conversation id is 400", (await h.call("handoff", { conversation_id: "a b", to: "alice@x.test" })).status, 400);
    t("every labelled value is accepted", await (async () => { const g = []; for (const l of ["needs_reply", "needs_developer", "fyi"]) { g.push((await h.call("handoff", { conversation_id: "c1", to: "rafa@x.test", label: l })).status); } return g; })(), [200, 200, 200]);
  }

  // ============ the alert: count, For me, Handled, reassign ===============================
  {
    const env = makeEnv(), h = harness(env);
    h.as(...NICOLE);
    await h.call("handoff", { conversation_id: "c1", to: "alice@x.test", label: "needs_reply", note: "price" });
    await h.call("handoff", { conversation_id: "c2", to: "alice@x.test", label: "fyi" });
    h.as(...ALICE);
    const l = await h.call("list", null);
    t("Alice sees 2 for her; the list carries who I am and the people", [l.body.for_me_count, l.body.me, l.body.handoff_ready], [2, "alice@x.test", true]);
    t("people are only the three real staff users, with their names, never a client or seller", l.body.people.map((p) => [p.email, p.name]).sort(), [["alice@x.test", "Pra. Alice"], ["nicole@x.test", "Nicole"], ["rafa@x.test", "Pr. Rafa"]]);
    t("For me lists just those two; the other person's list is empty", [(await h.call("list", null, "status=forme")).body.conversations.map((c) => c.id).sort(), (await (async () => { h.as(...NICOLE); const r = await h.call("list", null, "status=forme"); return [r.body.conversations.length, r.body.for_me_count]; })())], [["c1", "c2"], [0, 0]]);
    h.as(...ALICE);
    t("For me combines with the language filter", (await h.call("list", null, "status=forme&language=pt")).body.conversations.map((c) => c.id), ["c2"]);
    t("the count ignores the filters on the screen", (await h.call("list", null, "language=pt")).body.for_me_count, 2);
    t("opening a conversation does not clear the alert", [(await h.call("open", { conversation_id: "c1" })).body.conversation.handoff_pending, (await h.call("list", null)).body.for_me_count], [true, 2]);
    // Handled
    h.as(...NICOLE);
    t("only the person it is for can mark it handled", [(await h.call("handoff-clear", { conversation_id: "c1" })).status, conv(env, "c1").handoff_seen], [403, 0]);
    h.as(...ALICE);
    const hc = await h.call("handoff-clear", { conversation_id: "c1" });
    t("Handled clears the alert, keeps it with Alice, writes an audit row", [hc.status, conv(env, "c1").handoff_seen, conv(env, "c1").assigned_to, hc.body.conversation.handoff_pending, (await h.call("list", null)).body.for_me_count, rows(env, "SELECT actor, action, conversation_id FROM social_inbox_audit WHERE action = 'handoff_clear'")], [200, 1, "alice@x.test", false, 1, [{ actor: "alice@x.test", action: "handoff_clear", conversation_id: "c1" }]]);
    t("clearing what is not pending is refused", (await h.call("handoff-clear", { conversation_id: "c1" })).status, 400);
    t("Handled does not change status, unread or send anything", [conv(env, "c1").status, conv(env, "c1").unread_count === 0 || conv(env, "c1").unread_count === 2, h.fetched.length], ["open", true, 0]);
    // reassign: hand it on
    const re = await h.call("handoff", { conversation_id: "c2", to: "rafa@x.test", label: "needs_developer", note: "not mine" });
    t("handing on moves the alert: Alice 0, Rafa 1, a new audit row", [re.status, (await h.call("list", null)).body.for_me_count, (() => { h.as(...RAFA); return null; })(), (await h.call("list", null)).body.for_me_count, rows(env, "SELECT actor, action FROM social_inbox_audit WHERE action = 'handoff' ORDER BY at, rowid").map((r) => r.actor)], [200, 0, null, 1, ["nicole@x.test", "nicole@x.test", "alice@x.test"]]);
    t("the new note and label replace the old", [conv(env, "c2").handoff_note, conv(env, "c2").handoff_label, conv(env, "c2").handoff_by, conv(env, "c2").handoff_seen], ["not mine", "needs_developer", "alice@x.test", 0]);
    // Assign to me / unassign clear an alert
    const as = await h.call("assign", { conversation_id: "c2" });
    t("Assign to me keeps working and clears the alert; audit says assign", [as.status, conv(env, "c2").assigned_to, conv(env, "c2").handoff_seen, as.body.conversation.handoff_pending, rows(env, "SELECT COUNT(*) n FROM social_inbox_audit WHERE action = 'assign' AND actor = 'rafa@x.test'")[0].n], [200, "rafa@x.test", 1, false, 1]);
    h.as(...NICOLE);
    await h.call("handoff", { conversation_id: "c3", to: "rafa@x.test" });
    h.as(...RAFA);
    await h.call("assign", { conversation_id: "c3", assigned: false });
    t("Unassign clears the alert too", [conv(env, "c3").assigned_to, conv(env, "c3").handoff_seen, (await h.call("list", null)).body.for_me_count], [null, 1, 0]);
    t("a spam or blocked conversation is not counted", await (async () => { h.as(...NICOLE); await h.call("handoff", { conversation_id: "c3", to: "rafa@x.test" }); env.raw.exec("UPDATE social_inbox_conversation SET status = 'spam' WHERE id = 'c3'"); h.as(...RAFA); return (await h.call("list", null)).body.for_me_count; })(), 0);
    t("the list marks the For row fields", await (async () => { h.as(...NICOLE); await h.call("handoff", { conversation_id: "c1", to: "rafa@x.test", label: "fyi", note: "hi" }); const r = (await h.call("list", null)).body.conversations.find((c) => c.id === "c1"); return [r.assigned_to, r.handoff_pending, r.handoff_label, r.handoff_note, r.handoff_by]; })(), ["rafa@x.test", true, "fyi", "hi", "nicole@x.test"]);
  }

  // ============ the Worker routes =========================================================
  {
    const worker = read("worker/index.js");
    t("index.js routes handoff and handoff-clear to the inbox handler (POST)", [/\/api\/bs\/social\/inbox\/handoff"\s*&&\s*method === "POST"\)\s*\{\s*return handleBsSocialInbox\(request, env, "handoff"/.test(worker), /\/api\/bs\/social\/inbox\/handoff-clear"\s*&&\s*method === "POST"\)\s*\{\s*return handleBsSocialInbox\(request, env, "handoff-clear"/.test(worker)], [true, true]);
  }

  // ============ the page ==================================================================
  {
    const page = existsSync(here("social-inbox.html")) ? read("social-inbox.html") : "";
    const script = slice(page, "/* INBOX-START */", "/* INBOX-END */");
    const css = slice(page, "<style", "</style>");
    t("no innerHTML, no pop-ups in the page script", [/innerHTML/.test(script), /(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(script)], [false, false]);
    // item A: the calm look
    t("A: no solid black chip or square: the old black network squares and the black pill button class are gone", [/\.inbox-ico/.test(css), /inbox-ico/.test(script), /\.btn-gold\s*\{[^}]*var\(--text\)/.test(css)], [false, false, false]);
    t("A: one gold outlined button class for the main action (Send), no solid black", [/\.btn-main\s*\{[^}]*background:\s*var\(--gold-dim\)/.test(css), (script.match(/"btn-main"/g) || []).length >= 1, /btn\(t\("Enviar", "Send"\), "btn-main"/.test(script)], [true, true, true]);
    t("A: selected quick button is a soft gold fill with a gold outline and dark text", [/\.inbox-quick button\.is-on\s*\{[^}]*rgba\(201,\s*164,\s*58,\s*\.14\)/.test(css), /\.inbox-quick button\.is-on\s*\{[^}]*border-color:\s*(var\(--gold\)|#c9a43a)/i.test(css), /\.inbox-quick button\.is-on\s*\{[^}]*color:\s*var\(--text\)/.test(css)], [true, true, true]);
    t("A: gold text uses #7a5c2e, never #C9A43A as a text colour in the inbox rules", [/#7a5c2e/i.test(css), /\.inbox[^{]*\{[^}]*[^-]color:\s*#c9a43a/i.test(css)], [true, false]);
    t("A: thin neutral outlines on the inbox buttons", /\.inbox-quick button\s*\{[^}]*border:\s*1px solid/.test(css), true);
    // item B: one logo function
    t("B: one function netIcon renders every network mark: the logo path appears once, inside it", [(script.match(/assets\/logos\//g) || []).length, /function netIcon\([^)]*\)\s*\{[^}]*assets\/logos\//.test(script)], [1, true]);
    t("B: the official logo files (shrunk, not recoloured) sit in assets/logos in all three copies, and the page never fetches them by script", [/"assets\/logos\/" \+ /.test(script), ["assets","www/assets","ios/App/App/public/assets"].every((d) => existsSync(here(d + "/logos/instagram.png")) && existsSync(here(d + "/logos/facebook.png"))), /fetch\([^)]*logos/.test(script)], [true, true, false]);
    t("B: the only createElement(\"img\") with a logo is in netIcon; the row, the detail and the account list call netIcon", [(script.match(/netIcon\(/g) || []).length >= 4, /function row\([^]*?netIcon\(/.test(script), /function renderDetail\([^]*?netIcon\(/.test(script), /function renderAccounts\([^]*?netIcon\(/.test(script)], [true, true, true, true]);

    function FakeNode(tag, doc) { this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.attributes = {}; this.listeners = {}; this._text = ""; this.className = ""; this.value = ""; this.disabled = false; this.hidden = false; this.style = {}; this.id = ""; }
    Object.defineProperty(FakeNode.prototype, "textContent", { get() { return this.children.length ? this._text + this.children.map((c) => c.textContent).join(" ") : this._text; }, set(v) { this.children = []; this._text = String(v); } });
    FakeNode.prototype.appendChild = function (c) { this.children.push(c); return c; };
    FakeNode.prototype.append = function (...cs) { cs.forEach((c) => this.children.push(typeof c === "string" ? Object.assign(new FakeNode("#text", this.doc), { _text: c }) : c)); };
    FakeNode.prototype.replaceChildren = function (...cs) { this.children = []; this._text = ""; this.append(...cs); };
    FakeNode.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); if (k === "id") { this.id = String(v); } };
    FakeNode.prototype.getAttribute = function (k) { return k in this.attributes ? this.attributes[k] : null; };
    FakeNode.prototype.addEventListener = function (e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); };
    FakeNode.prototype.click = function () { (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {} })); };
    FakeNode.prototype.fire = function (e) { (this.listeners[e] || []).forEach((fn) => fn({ target: this })); };
    FakeNode.prototype.scrollHeight = 777;
    FakeNode.prototype.focus = function () {};
    FakeNode.prototype.select = function () {};
    FakeNode.prototype.walk = function (fn) { fn(this); this.children.forEach((c) => c.walk(fn)); };
    FakeNode.prototype.replaceWith = function (n) { this.replacedBy = n; };

    function boot(role, email, store) {
      const doc = { created: [], nodes: {}, createElement(tag) { const n = new FakeNode(tag, doc); doc.created.push(n); return n; }, createTextNode(s) { return Object.assign(new FakeNode("#text", doc), { _text: String(s) }); }, getElementById(id) { return doc.nodes[id] || (doc.nodes[id] = Object.assign(new FakeNode("div", doc), { id })); }, addEventListener() {}, visibilityState: "visible", body: new FakeNode("body") };
      const mem = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; } });
      const session = { apex_role: role, apex_email: email };
      const ctx = { doc, posted: [], data: null, opened: null, store, win: null, find(root, pick) { let f = null; root.walk((n) => { if (!f && pick(n)) { f = n; } }); return f; }, all(root, pick) { const f = []; root.walk((n) => { if (pick(n)) { f.push(n); } }); return f; }, text() { return Object.values(doc.nodes).map((n) => n.textContent).join(" ").replace(/\s+/g, " "); } };
      const win = {
        console, Date, Intl, Number, Math, Object, Promise, JSON, Array, String, URL: { createObjectURL: () => "blob:fake" }, encodeURIComponent, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
        document: doc, location: { search: "", pathname: "/social-inbox.html" }, history: { replaceState() {} }, localStorage: mem(store), sessionStorage: mem(session),
        navigator: { clipboard: { writeText: async () => {} } }, isEn: () => true, t: (a, b) => b,
        apiFetch: async (path, o) => { ctx.posted.push([path, o && o.body]); return { ok: true, status: 200, json: async () => (/inbox\/open/.test(path) ? ctx.opened : /inbox\/(handoff|handoff-clear)/.test(path) ? { conversation: ctx.opened && ctx.opened.conversation } : ctx.data), blob: async () => ({}) }; }
      };
      win.window = win; ctx.win = win;
      vm.createContext(win); vm.runInContext(script, win);
      return ctx;
    }
    const mk = (o) => Object.assign({ id: "c1", connection_id: "apex-instagram-en", network: "instagram", language: "en", customer_label: "Instagram ...1004", status: "open", unread_count: 2, assigned_to: null, last_message_at: "2026-12-29T15:00:00.000Z", last_preview: "ig hello", window_open: true, blocked: false, handoff_pending: false }, o || {});
    const PEOPLE = [{ email: "alice@x.test", name: "Pra. Alice" }, { email: "rafa@x.test", name: "Pr. Rafa" }, { email: "nicole@x.test", name: "Nicole" }];
    const listFor = (me, extra) => Object.assign({
      me, people: PEOPLE, handoff_ready: true, for_me_count: 2,
      conversations: [mk(), mk({ id: "c2", network: "facebook", connection_id: "apex-facebook-pt", language: "pt", customer_label: "Maria", assigned_to: "alice@x.test", handoff_pending: true, handoff_by: "nicole@x.test", handoff_label: "needs_developer", handoff_note: "<b>look</b> at the price", unread_count: 0 })],
      unread_total: 2, counts: {}, next_before: null, accounts: [{ id: "apex-instagram-en", network: "instagram", language: "en", name: "@x", health: "needs_reconnect" }, { id: "apex-facebook-pt", network: "facebook", language: "pt", name: "Page", health: "ok" }]
    }, extra || {});

    if (script) {
      // defaults per person, remembered choice
      const s1 = {}; let c = boot("rafa", "rafa@x.test", s1);
      c.data = listFor("rafa@x.test"); await c.win.pageReady(); await new Promise((r) => setImmediate(r));
      t("a first visit by Pr. Rafa starts on All: no language is hidden by default (Nicole 12/31/2026); a person can still choose one and it is remembered", [c.posted[0][0].includes("language="), /INBOX_QUICK_DEFAULTS = \{\}/.test(script)], [false, true]);
      const quick = () => c.find(c.doc.nodes.inboxQuick, (n) => n.className === "inbox-quick");
      const qbtns = () => c.all(c.doc.nodes.inboxQuick, (n) => n.tagName === "BUTTON");
      t("four quick buttons in order: All, English, Portuguese, For me", qbtns().map((b) => b.textContent.replace(/\s*\(\d+\)/, "").replace(/\s+/g, " ").trim()), ["All", "English", "Portuguese", "For me"]);
      t("All is the selected one on a first visit, the others are not", qbtns().map((b) => /is-on/.test(b.className)), [true, false, false, false]);
      t("the language drop-down shows All on a first visit: the old filter still works", c.find(c.doc.nodes.inboxFilters, (n) => n.id === "fLang").value, "");
      t("the For me button shows the count", qbtns()[3].textContent.includes("2"), true);
      t("the header shows how many are for you", c.doc.nodes.inboxUnread.textContent.includes("2 for you"), true);
      c.posted.length = 0; qbtns()[1].click(); await new Promise((r) => setImmediate(r));
      t("English asks for language=en and is remembered for this person on this device", [c.posted[0][0].includes("language=en"), c.posted[0][0].includes("status="), Object.values(s1).includes("en"), Object.keys(s1).some((k) => k.includes("rafa@x.test"))], [true, false, true, true]);
      c.posted.length = 0; qbtns()[3].click(); await new Promise((r) => setImmediate(r));
      t("For me asks for status=forme with no language", [c.posted[0][0].includes("status=forme"), c.posted[0][0].includes("language=")], [true, false]);
      c.posted.length = 0; qbtns()[0].click(); await new Promise((r) => setImmediate(r));
      t("All clears the language and the state", [c.posted[0][0], Object.values(s1).includes("all")], ["/api/bs/social/inbox", true]);
      c.posted.length = 0; const fl = c.find(c.doc.nodes.inboxFilters, (n) => n.id === "fLang"); fl.value = "pt"; fl.fire("change"); await new Promise((r) => setImmediate(r));
      t("the existing language drop-down still filters, and the quick buttons follow it", [c.posted[0][0].includes("language=pt"), qbtns().map((b) => /is-on/.test(b.className))], [true, [false, false, true, false]]);
      // second visit: the stored choice wins over the default
      const s2 = {}; s2[Object.keys(s1)[0]] = "forme";
      c = boot("rafa", "rafa@x.test", s2); c.data = listFor("rafa@x.test"); await c.win.pageReady(); await new Promise((r) => setImmediate(r));
      t("a remembered choice beats the default", c.posted[0][0].includes("status=forme"), true);
      c = boot("alice", "alice@x.test", {}); c.data = listFor("alice@x.test"); await c.win.pageReady(); await new Promise((r) => setImmediate(r));
      t("Pra. Alice starts on All channels", c.posted[0][0].includes("language="), false);
      c = boot("developer", "nicole@x.test", {}); c.data = listFor("nicole@x.test"); await c.win.pageReady(); await new Promise((r) => setImmediate(r));
      t("Nicole starts on All channels", c.posted[0][0].includes("language="), false);
      c = boot("", "", {}); c.data = listFor("x@x.test"); await c.win.pageReady(); await new Promise((r) => setImmediate(r));
      t("a person with no default starts on All", c.posted[0][0], "/api/bs/social/inbox");
      c = boot("developer", "nicole@x.test", { whatever: "x" }); c.data = listFor("nicole@x.test"); await c.win.loadInbox(); 
      t("the quick buttons render with no stored value (no crash)", c.all(c.doc.nodes.inboxQuick, (n) => n.tagName === "BUTTON").length, 4);

      // the row and the logos
      c = boot("alice", "alice@x.test", {}); c.data = listFor("alice@x.test"); await c.win.loadInbox();
      t("the row says For Pra. Alice with the label and the note as plain characters", ["For Pra. Alice", "Needs developer", "<b>look</b> at the price", "from Nicole"].filter((w) => !c.text().includes(w)), []);
      t("no black letter squares: no ig or f marks", c.all(c.doc.nodes.inboxList, (n) => /inbox-ico/.test(n.className)).length, 0);
      const imgs = c.all(c.doc.nodes.inboxList, (n) => n.tagName === "IMG");
      t("each row shows the real logo image from assets/logos with the network as alt text (Portuguese channel first: Facebook Portuguese, then Instagram English)", imgs.map((i) => [i.getAttribute("src"), i.getAttribute("alt")]), [["assets/logos/facebook.png", "Facebook"], ["assets/logos/instagram.png", "Instagram"]]);
      t("the network name is also written in words", ["Instagram", "Facebook"].filter((w) => !c.text().includes(w)), []);
      const bare = c.win.netIcon("instagram"); bare.fire("error");
      t("a missing logo file falls back to the network name in words, never a letter square", [bare.tagName, !!bare.replacedBy, bare.replacedBy && bare.replacedBy.textContent], ["IMG", true, "Instagram"]);
      const named = c.win.netIcon("facebook", true); const fimg = named.children[0]; fimg.fire("error");
      t("with the name written beside it, a missing logo leaves the name in words", [named.textContent.includes("Facebook"), !!fimg.replacedBy], [true, true]);
      t("an unknown network is shown as its name, with no image", c.win.netIcon("tiktok").tagName, "SPAN");
      t("the account warning also uses the logo", c.all(c.doc.nodes.inboxAccounts, (n) => n.tagName === "IMG").length, 1);

      // hand off control and Handled
      c.opened = { conversation: mk({ id: "c2", network: "facebook", language: "pt", assigned_to: "alice@x.test", handoff_pending: true, handoff_by: "nicole@x.test", handoff_label: "needs_developer", handoff_note: "look" }), window_open: true, window_hours_left: 5, messages: [] };
      await c.win.openConversation("c2");
      const det = () => c.doc.nodes.inboxDetail;
      const detBtn = (label) => c.find(det(), (n) => n.tagName === "BUTTON" && n.textContent === label);
      t("an open conversation has 'Not for me: hand to...' and, for the person it is for, Handled", [!!detBtn("Not for me: hand to..."), !!detBtn("Handled")], [true, true]);
      t("the detail says who it is for and why", ["For Pra. Alice", "Needs developer", "look"].filter((w) => !c.text().includes(w)), []);
      detBtn("Not for me: hand to...").click();
      const sel = c.find(det(), (n) => n.id === "handTo"), note = c.find(det(), (n) => n.id === "handNote"), lab = c.find(det(), (n) => n.id === "handLabel");
      t("the panel offers only the other real staff, an optional 200 character note and the three labels", [sel && c.all(sel, (n) => n.tagName === "OPTION").map((o) => o.value).filter(Boolean).sort(), note && note.getAttribute("maxlength"), lab && c.all(lab, (n) => n.tagName === "OPTION").map((o) => o.value).filter(Boolean)], [["nicole@x.test", "rafa@x.test"], "200", ["needs_reply", "needs_developer", "fyi"]]);
      t("the person is not pre-chosen: Hand off needs a person first", [sel.value, !!c.find(det(), (n) => n.tagName === "BUTTON" && n.textContent === "Hand off")], ["", true]);
      c.posted.length = 0;
      c.find(det(), (n) => n.tagName === "BUTTON" && n.textContent === "Hand off").click(); await new Promise((r) => setImmediate(r));
      t("no person chosen: nothing is posted", c.posted.filter((x) => /handoff/.test(x[0])).length, 0);
      sel.value = "rafa@x.test"; sel.fire("change"); note.value = "Please answer in Portuguese"; note.fire("input"); lab.value = "needs_reply"; lab.fire("change");
      c.find(det(), (n) => n.tagName === "BUTTON" && n.textContent === "Hand off").click(); await new Promise((r) => setImmediate(r));
      const post = c.posted.find((x) => x[0] === "/api/bs/social/inbox/handoff");
      t("Hand off posts the conversation, the person, the note and the label", post && post[1], { conversation_id: "c2", to: "rafa@x.test", note: "Please answer in Portuguese", label: "needs_reply" });
      c.posted.length = 0; detBtn("Handled").click(); await new Promise((r) => setImmediate(r));
      t("Handled posts handoff-clear", c.posted.filter((x) => x[0] === "/api/bs/social/inbox/handoff-clear").map((x) => x[1]), [{ conversation_id: "c2" }]);
      t("Assign to me is still there", ["Assign to me", "Unassign"].some((w) => !!detBtn(w)), true);
      c.opened = Object.assign({}, c.opened, { conversation: mk({ id: "c2", assigned_to: null }) });
      await c.win.openConversation("c2");
      t("with nothing pending there is no Handled button", !!detBtn("Handled"), false);
      c.posted.length = 0;
      detBtn("Not for me: hand to...").click();
      const keep = c.find(det(), (n) => n.id === "handNote");
      await c.win.loadInbox(true);
      t("the quiet 30 second refresh keeps the open hand off panel and its note box", c.find(det(), (n) => n.id === "handNote") === keep, true);
      t("a hand off before the migration says so in words (handoff_ready false hides the control)", await (async () => { c.data = listFor("alice@x.test", { handoff_ready: false }); await c.win.loadInbox(); await c.win.openConversation("c2"); return !!detBtn("Not for me: hand to..."); })(), false);
    }
    t("the three page copies are identical", ["www/", "ios/App/App/public/"].map((d) => existsSync(here(d + "social-inbox.html")) && read(d + "social-inbox.html") === page), [true, true]);
  }
} catch (e) {
  fails++;
  out("FAIL  " + (e && e.stack));
}
const all = logged.join("\n");
t("no token in any log", all.includes("TOK-FAKE"), false);
out(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
