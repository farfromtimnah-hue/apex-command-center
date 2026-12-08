// Forced app update: the REAL client block from native-bridge.js on a tiny fake
// DOM, and the REAL Worker settings reader. No network, no database.
//
//   node scripts/test-force-update.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeDb } from "./fixtures/d1-shim.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

const bridge = read("native-bridge.js");
const block = bridge.slice(bridge.indexOf("// FORCED APP UPDATE"));
ok(read("ios/App/App/public/native-bridge.js").endsWith(block), "iOS copy carries the same block");

function store() { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; }

const TOKEN = "a".repeat(64);
async function run({ native = true, build = "23", data, fetchFails, status = true, lang, local = store(), token = TOKEN, now = 1000000 }) {
  const body = { children: [], appendChild(n) { n.parentNode = this; this.children.push(n); }, removeChild(n) { this.children.splice(this.children.indexOf(n), 1); } };
  const el = () => ({ children: [], style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, appendChild(n) { this.children.push(n); } });
  const opened = [], posts = []; let fetched = 0;
  const session = store();
  if (lang) { session.setItem("apex_lang", lang); }
  if (token) { local.setItem("apex_apns_token", token); }
  const document = { readyState: "complete", body, createElement: el, addEventListener() {}, getElementById: (id) => body.children.find((c) => c.id === id) || null };
  const window = {
    Capacitor: { Plugins: { App: { getInfo: () => Promise.resolve({ build }) } } },
    localStorage: local, navigator: { language: "pt-BR" }, setTimeout, clearTimeout, open: (u) => opened.push(u),
    fetch: (u, init) => {
      if (init && init.method === "POST") { posts.push(JSON.parse(init.body)); return Promise.resolve({ ok: true }); }
      fetched++; return fetchFails ? Promise.reject(new Error("offline")) : Promise.resolve({ ok: status, json: () => Promise.resolve(data) });
    }
  };
  vm.runInNewContext(block, { window, document, sessionStorage: session, apexIsNative: () => native, Promise, Date: { now: () => now }, Number, String, Error, JSON });
  for (let i = 0; i < 3; i++) { await new Promise((r) => setImmediate(r)); }
  const screen = body.children[0];
  return { screen, opened, posts, local, fetched, body, texts: screen ? screen.children.map((c) => c.textContent) : [], buttons: screen ? screen.children.filter((c) => c.onclick) : [] };
}

const min = { min_build: 24, recommended_build: null, delay_minutes: 45 }, rec = { min_build: null, recommended_build: 24, delay_minutes: 45 };
let r = await run({ data: { min_build: null, recommended_build: null } });
ok(!r.screen, "unset numbers show nothing");
r = await run({ data: min });
ok(r.screen && r.screen.attrs["data-required"] === "1" && r.buttons.length === 1, "urgent: no delay, one button");
ok(r.texts.includes("Atualização obrigatória"), "Portuguese with accents");
r.buttons[0].onclick();
ok(r.opened[0] === "https://apps.apple.com/app/id6808500506", "button opens the App Store listing");
ok((await run({ data: min, lang: "en" })).texts.includes("Update required"), "English");
ok(!(await run({ data: min, build: "24" })).screen, "at the minimum: nothing");
r = await run({ data: rec, lang: "en" });
ok(r.screen && r.screen.attrs["data-required"] === "0" && r.buttons.length === 2, "normal: update or put off");
ok(r.texts.some((t) => /ONE time only, for 45 minutes/.test(t)), "the screen says it works once only");
ok(r.texts.includes("I am doing something urgent now. Remind me to update."), "her wording");
r.buttons[1].onclick();
ok(!r.body.children.length && r.posts[0].token === TOKEN && r.posts[0].lang === "en", "Later closes and asks for the push");
const local = r.local;
ok(!(await run({ data: rec, local, now: 1000000 + 44 * 60000 })).screen, "not interrupted during the delay, even after a restart");
r = await run({ data: rec, local, now: 1000000 + 46 * 60000 });
ok(r.screen && r.buttons.length === 1, "after the delay there is no Later");
ok(!!(await run({ data: min, local })).screen, "urgent ignores a running delay");
r = await run({ data: { recommended_build: 25, delay_minutes: 45 }, local, now: 9000000 });
ok(r.buttons.length === 2, "a newer recommended build earns one new delay");
r = await run({ data: rec, local, build: "24" });
ok(!r.screen && r.posts[0].cancel === true, "updating cancels the waiting reminder");
r = await run({ data: rec, token: null });
ok(r.texts.includes("Estou fazendo algo urgente agora. Vou atualizar depois."), "no push token: no reminder promised");
ok(!(await run({ fetchFails: true })).screen, "offline: let in");
ok(!(await run({ data: min, status: false })).screen, "server error: let in");
ok(!(await run({ data: min, build: "" })).screen, "unknown build: let in");
r = await run({ data: min, native: false });
ok(!r.screen && r.fetched === 0, "web: nothing, not even a request");

// The reminder: REAL Worker functions on in-memory SQLite and the real migration.
const db = makeDb();
db.raw.exec(read("migrations/apns_device_tokens.sql"));
db.raw.exec(read("migrations/app_update_reminders.sql"));
db.raw.prepare("INSERT INTO apns_device_tokens (token, user_email) VALUES (?, ?)").run(TOKEN, "o@example.com");
const pushes = [];
const src = read("worker/index.js");
const part = src.slice(src.indexOf("var APP_UPDATE_DELAY_MINUTES"), src.indexOf("function jsonOk(data)"));
const w = new Function("jsonOk", "jsonErr", "sendApns", "pushBlockedAddresses", part + "return { post: handlePostAppUpdateRemind, cron: runAppUpdateReminders };")(
  (d) => d, (e, s) => ({ error: e, status: s }), async (env, row, p) => { pushes.push(p); return { ok: true }; }, async () => new Set());
const env = { DB: db.DB, APP_RECOMMENDED_BUILD: "24" };
const req = (b) => ({ json: async () => b });
const due = () => db.raw.exec("UPDATE app_update_reminders SET due_at = datetime('now', '-1 minute')");
ok((await w.post(req({ token: "b".repeat(64) }), env)).scheduled === false, "an unregistered device gets nothing");
await w.post(req({ token: TOKEN, lang: "pt" }), env);
ok((await w.cron(env)) === 0 && pushes.length === 0, "nothing before it is due");
due();
ok((await w.cron(env)) === 1 && pushes[0].title === "Hora de atualizar o Apex", "one push when due");
await w.post(req({ token: TOKEN }), env); due();
ok((await w.cron(env)) === 0, "never a second push for the same build");
ok((await w.cron({})) === 0, "unset: the cron reads no database");

const worker = read("worker/index.js");
const a = worker.indexOf("function appBuildSetting"), b = worker.indexOf("// POST /api/app-update/remind");
const handle = new Function("jsonOk", "APP_UPDATE_DELAY_MINUTES", worker.slice(a, b) + "return handleGetAppVersion;")((d) => d, 45);
ok(JSON.stringify(handle({})) === '{"min_build":null,"recommended_build":null,"delay_minutes":45}', "settings unset by default");
ok(JSON.stringify(handle({ APP_MIN_BUILD: " 23 ", APP_RECOMMENDED_BUILD: "1.5" })) === '{"min_build":23,"recommended_build":null,"delay_minutes":45}', "only whole numbers count");
ok(worker.includes('path === "/api/app-version" && method === "GET"'), "route is wired");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
