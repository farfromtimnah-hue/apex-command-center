// T19. Apex connector for Claude: the two screens (section K). The approval
// page claude-approve.html and the owner's card in portal.html and its iOS
// copy. A source scan of each, and their behaviour: the REAL script text of
// the page runs in a small stand in page (scripts/fixtures/mini-dom.mjs) with
// a fake fetch and a fake sessionStorage. No browser, no network.
//
//   node scripts/test-connector-pages.mjs
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";
import { makeChecker } from "./fixtures/connector-world.mjs";

const T = makeChecker();
const ok = T.ok;
const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const WORKER = "https://apex-api.farfromtimnah.workers.dev";
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
// The words of a screen as the page holds them: a JavaScript string with \u escapes.
const js = (s) => JSON.stringify(s).slice(1, -1).replace(/[\u0080-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
// What no customer facing source may hold.
function scan(label, src) {
  ok(!/\b(alert|confirm|prompt)\s*\(/.test(src), label + ": no alert(, confirm( or prompt(");
  const links = (src.match(/\b(src|href)\s*=\s*["'][^"']*["']/g) || []).concat(src.match(/setAttribute\("(src|href)",\s*"[^"]*"\)/g) || []);
  ok(links.every((l) => !/https?:|\/\//.test(l)), label + ": every src and href is a relative file", links.filter((l) => /https?:|\/\//.test(l)));
  ok(!/[–—]|&mdash;|&ndash;|&#8212;|&#8211;|\\u2014|\\u2013/.test(src), label + ": no long dash and no en dash");
  ok(!/\bcost\b|\bcusto\b/i.test(src), label + ": never the word cost (nor custo)");
}

// ======================================================================
// 1. claude-approve.html: the source.
// ======================================================================
const page = read("claude-approve.html");
const pageScript = /<script>([\s\S]*?)<\/script>/.exec(page)[1];
{
  scan("claude-approve.html", page);
  const K1 = [
    ["Connect Claude to Apex", "Conectar o Claude à Apex"],
    ["Claude (claude.ai) is asking to connect to your business.", "O Claude (claude.ai) está pedindo para se conectar à sua empresa."],
    ["Business", "Empresa"], ["Signed in as", "Conectado como"], ["Asked at", "Pedido às"],
    ["Claude can only read. It cannot change, send or delete anything.", "O Claude só pode ler. Ele não pode alterar, enviar nem apagar nada."],
    ["Claude sees nothing until you turn areas on in Settings.", "O Claude não vê nada até você liberar as áreas nos Ajustes."],
    ["Never forward or share the address of this page or of the next one.", "Nunca encaminhe nem compartilhe o endereço desta página nem o da próxima."],
    ["Allow", "Permitir"], ["Deny", "Recusar"], ["Try again", "Tentar de novo"], ["Open Apex", "Abrir a Apex"],
    ["Sign in to Apex in a new tab, then come back to this tab and press Try again.", "Entre na Apex em uma nova aba, depois volte para esta aba e toque em Tentar de novo."],
    ["This request has expired. Start again from Claude.", "Este pedido expirou. Comece novamente pelo Claude."],
    ["Only the owner of the business can connect Claude.", "Somente quem é dono ou dona da empresa pode conectar o Claude."],
    ["This app cannot connect to Apex.", "Este aplicativo não pode se conectar à Apex."],
    ["This request was not started in this browser. Start again from Claude.", "Este pedido não foi iniciado neste navegador. Comece novamente pelo Claude."],
    ["Too busy right now. Try again in a few minutes.", "Muito movimento agora. Tente de novo em alguns minutos."]
  ];
  for (const [en, pt] of K1) {
    ok(pageScript.indexOf('["' + js(en) + '", "' + js(pt) + '"]') !== -1, "the page holds the line, English then Portuguese, exactly: " + en);
  }
  ok(/<title data-title-pt="Conectar o Claude &agrave; Apex" data-title-en="Connect Claude to Apex">Connect Claude to Apex<\/title>/.test(page), "the title is in both languages");
  // The same three lines as the Worker's own error pages, word for word.
  const worker = read("worker/index.js");
  for (const name of ["app", "browser", "busy"]) {
    const inWorker = new RegExp("\\b" + name + ": (\\[\"[^\\]]*\\])").exec(worker.slice(worker.indexOf("// Apex connector for Claude (connector run 1 of 3)")));
    ok(inWorker && pageScript.toLowerCase().indexOf(name + ": " + inWorker[1].toLowerCase()) !== -1, "the line " + name + " is the Worker's own line, word for word");
  }
  ok(/<meta name="referrer" content="no-referrer">/.test(page), "the page sets the referrer policy no-referrer");
  ok((page.match(/<script/g) || []).length === 1 && !/<script[^>]+src=/.test(page), "the page loads no script file at all: its one script is its own (no shared script can send the address anywhere)");
  ok(JSON.stringify((page.match(/<link rel="stylesheet" href="[^"]+"/g) || []).map((l) => /href="([^"?]+)/.exec(l)[1])) === JSON.stringify(["fonts.css", "mobile.css", "gm.css"]) &&
    ["fonts.css", "mobile.css", "gm.css"].every((f) => new RegExp('<link rel="stylesheet" href="' + f.replace(".", "\\.")).test(read("portal.html"))), "it links style files the portal links, and no other");
  ok(!/fonts\.googleapis|gstatic|googletagmanager|analytics|firebase|sentry/i.test(page), "no outside font, no analytics, no outside script");
  ok(/max-width: 480px/.test(page) && /min-height: 44px/.test(page) && /body\.lang-pt \.show-en \{ display: none; \}/.test(page) && /body\.lang-en \.show-pt \{ display: none; \}/.test(page), "one column of at most 480px, buttons at least 44px tall, the show-en and show-pt pattern");
  ok(pageScript.indexOf("if (window.top !== window.self) { return; }") < pageScript.indexOf("var WORKER_URL") && pageScript.indexOf("if (window.top !== window.self) { return; }") > 0, "the frame check is the first thing the script does");
  ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(pageScript), "text only ever goes in through textContent: no innerHTML, no eval");
  ok(!/location\.href|document\.referrer|document\.URL|location\.search|sendBeacon|XMLHttpRequest|console\./.test(pageScript) && (pageScript.match(/fetch\(/g) || []).length === 1, "the script never reads the whole address, never logs, and has ONE place that calls the server");
  ok(pageScript.indexOf('var WORKER_URL = "' + WORKER + '";') !== -1 && read("portal.html").indexOf('var WORKER_URL = "' + WORKER + '";') !== -1 && /localStorage\.getItem\("apex_client_token"\)/.test(pageScript) && /localStorage\.getItem\("apex_client_token"\)/.test(read("portal.html")),
    "the session token and the Worker's address are read as portal.html reads them");
  ok(/hour12: true/.test(pageScript) && !/timeZone/.test(pageScript), "the time is on a 12 hour clock in the device's own time zone (no timeZone option)");
  // _headers
  const headers = read("_headers");
  const rule = /\n\/claude-approve\*\n((?:  .*\n)+)/.exec(headers);
  ok(rule && rule[1] === "  Content-Security-Policy: frame-ancestors 'none'\n  X-Frame-Options: DENY\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n", "_headers has the rule for the approval page with its four headers", rule && rule[1]);
  const rules = (headers.match(/^\/\S*$/gm) || []);
  ok(rules.filter((r) => /claude/.test(r)).length === 1 && new RegExp("# Rule count: " + rules.length + " of the 100-rule limit").test(headers) && rules.length === 13, "it is ONE rule, and the file's rule count comment is right (13)", rules.length);
}

// ======================================================================
// 2. claude-approve.html: behaviour.
// ======================================================================
function store(init) {
  const m = new Map(Object.entries(init || {}));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, map: m };
}
const GOOD = { id: "req_1", redirect_uri: "https://claude.ai/api/mcp/auth_callback", state: "s" };
const ASK = { id: "req_1", business_name: "Pat's Roofing", signed_in_name: "Pat Owner", requested_at: "2026-12-07T15:00:00.000Z", app_name: "Claude (claude.ai)", return_host: "claude.ai", extra: "never kept" };
// o: { hash, session (a store), token, answers: [[status, json]] in order, framed, failFetch }
function open(o) {
  o = o || {};
  const session = o.session || store();
  const local = store(o.token === null ? {} : { apex_client_token: o.token || "tok_owner" });
  const sent = [], replaced = [];
  const answers = (o.answers || []).slice();
  const location = { hash: o.hash === undefined ? "" : o.hash, pathname: "/claude-approve.html", replace: (v) => { replaced.push(String(v)); } };
  const history = { calls: [], replaceState: function (a, b, c) { history.calls.push([a, b, c]); location.hash = ""; } };
  const fetch = function (url, init) {
    sent.push({ url: String(url), method: init.method, body: JSON.parse(init.body), auth: init.headers.Authorization, type: init.headers["Content-Type"] });
    if (o.failFetch) { return Promise.reject(new Error("offline")); }
    const a = answers.length ? answers.shift() : [500, null];
    return Promise.resolve({ status: a[0], json: () => (a[1] === undefined ? Promise.reject(new Error("no json")) : Promise.resolve(a[1])) });
  };
  const extra = { location: location, history: history, sessionStorage: session, localStorage: local, fetch: fetch, navigator: { language: o.language || "en-US" }, atob: atob, URL: URL, Intl: Intl, JSON: JSON, Date: Date };
  if (o.framed) { extra.top = { other: true }; extra.self = { me: true }; }
  const p = loadPage(['var r = document.createElement("div"); r.id = "claudeApprove"; document.body.appendChild(r);', pageScript], extra);
  return Object.assign(p, { sent: sent, replaced: replaced, session: session, local: local, history: history, location: location });
}
const HASH = "#p=" + b64(GOOD) + "&g=TAGtag_-123";
const two = (en, pt) => en + " " + pt;
const LINES = {
  signIn: two("Sign in to Apex in a new tab, then come back to this tab and press Try again.", "Entre na Apex em uma nova aba, depois volte para esta aba e toque em Tentar de novo."),
  expired: two("This request has expired. Start again from Claude.", "Este pedido expirou. Comece novamente pelo Claude."),
  owner: two("Only the owner of the business can connect Claude.", "Somente quem é dono ou dona da empresa pode conectar o Claude."),
  app: two("This app cannot connect to Apex.", "Este aplicativo não pode se conectar à Apex."),
  browser: two("This request was not started in this browser. Start again from Claude.", "Este pedido não foi iniciado neste navegador. Comece novamente pelo Claude."),
  busy: two("Too busy right now. Try again in a few minutes.", "Muito movimento agora. Tente de novo em alguns minutos.")
};
const says = (p, name) => p.text().indexOf(LINES[name]) !== -1 && Object.keys(LINES).filter((k) => k !== name).every((k) => p.text().indexOf(LINES[k]) === -1);
const ALLOW = "Allow Permitir", DENY = "Deny Recusar", AGAIN = "Try again Tentar de novo", OPEN = "Open Apex Abrir a Apex";

{
  // The first load.
  const p = open({ hash: HASH, answers: [[200, ASK]] });
  ok(p.history.calls.length === 1 && JSON.stringify(p.history.calls[0]) === JSON.stringify([null, "", "/claude-approve.html"]), "the fragment is removed from the address bar with history.replaceState(null, \"\", location.pathname)", p.history.calls);
  ok(p.session.getItem("apex_claude_blob") === JSON.stringify({ p: b64(GOOD), g: "TAGtag_-123" }), "p and g are saved in sessionStorage under the one key apex_claude_blob");
  await p.settle();
  ok(p.sent.length === 1 && p.sent[0].url === WORKER + "/api/claude/requests" && p.sent[0].method === "POST" && JSON.stringify(p.sent[0].body) === JSON.stringify({ p: b64(GOOD), g: "TAGtag_-123" }) && p.sent[0].auth === "Bearer tok_owner" && p.sent[0].type === "application/json",
    "it POSTs { p, g } once to /api/claude/requests with the session token", p.sent);
  const kept = JSON.parse(p.session.getItem("apex_claude_req:req_1"));
  ok(JSON.stringify(Object.keys(kept)) === JSON.stringify(["id", "business_name", "signed_in_name", "requested_at", "app_name", "return_host"]), "it keeps only id, business_name, signed_in_name, requested_at, app_name and return_host of the answer", Object.keys(kept));
  const text = p.text();
  ok(["Claude (claude.ai) is asking to connect to your business.", "O Claude (claude.ai) está pedindo para se conectar à sua empresa.", "Claude (claude.ai)", "claude.ai", "Business", "Empresa", "Pat's Roofing", "Signed in as", "Conectado como", "Pat Owner", "Asked at", "Pedido às",
    "Claude can only read. It cannot change, send or delete anything.", "O Claude só pode ler. Ele não pode alterar, enviar nem apagar nada.", "Claude sees nothing until you turn areas on in Settings.", "O Claude não vê nada até você liberar as áreas nos Ajustes.",
    "Never forward or share the address of this page or of the next one.", "Nunca encaminhe nem compartilhe o endereço desta página nem o da próxima."].every((t) => text.indexOf(t) !== -1), "the ask shows the app, the return host, the business, the signed in name, the three lines, in both languages", text.slice(0, 300));
  ok(/\b(AM|PM)\b/.test(text) && /Dec 7, 2026/.test(text) && text.indexOf("2026-12-07T15") === -1, "the request time is shown on a 12 hour clock, not as the stored text", (text.match(/Dec[^P]*[AP]M/) || [])[0]);
  ok(p.visibleButton(ALLOW) && p.visibleButton(DENY) && p.buttons().length === 3, "with two buttons, Allow and Deny (and the language switch)", p.buttons().map((b) => b.textContent));
  ok(p.doc.body.className === "lang-en" && p.doc.title === "Connect Claude to Apex" && p.session.getItem("apex_lang") === null, "the page is in the device's language (English here), and that guess is not kept as a choice");
  p.click("EN PT");
  ok(p.doc.body.className === "lang-pt" && p.doc.title === "Conectar o Claude à Apex" && p.session.getItem("apex_lang") === "pt", "the language switch changes the page to Portuguese and keeps the choice");
  ok(open({ hash: HASH, answers: [[200, ASK]], language: "pt-BR" }).doc.body.className === "lang-pt" && open({ hash: HASH, answers: [[200, ASK]], session: store({ apex_lang: "pt" }) }).doc.body.className === "lang-pt", "a Portuguese device, or the choice the Apex pages kept, opens it in Portuguese");

  // The same tab loaded again: the same blob posts nothing.
  const again = open({ session: p.session, answers: [[200, ASK]] });
  await again.settle();
  ok(again.sent.length === 0 && again.visibleButton(ALLOW) && again.text().indexOf("Pat's Roofing") !== -1, "a page loaded twice with the same blob POSTs once: the reload shows the ask from what it kept", again.sent.length);
  const withHash = open({ hash: HASH, session: p.session, answers: [[200, ASK]] });
  await withHash.settle();
  ok(withHash.sent.length === 0 && withHash.visibleButton(ALLOW), "the same when the address still carries the same request");

  // Allow.
  const a = open({ session: p.session, answers: [[200, { complete: "https://connector.example/oauth/complete?req=req_1&t=ticket" }]] });
  a.click(ALLOW);
  ok(a.buttons().filter((b) => b.textContent === ALLOW || b.textContent === DENY).every((b) => b.disabled === true), "a press disables both buttons");
  a.buttons().filter((b) => b.textContent === ALLOW || b.textContent === DENY).forEach((b) => { b.disabled = false; b.click(); b.disabled = true; });
  await a.settle();
  ok(a.sent.length === 1 && a.sent[0].url === WORKER + "/api/claude/requests/req_1/decision" && JSON.stringify(a.sent[0].body) === '{"allow":true}', "Allow POSTs { allow: true } to the decision route once", a.sent);
  ok(JSON.stringify(a.replaced) === JSON.stringify(["https://connector.example/oauth/complete?req=req_1&t=ticket"]), "and goes to the complete address with location.replace", a.replaced);
  ok(a.session.getItem("apex_claude_done:req_1") === "1", "the blob is marked decided");
  const after = open({ session: p.session, hash: HASH, answers: [[200, ASK]] });
  await after.settle();
  ok(after.sent.length === 0 && says(after, "expired") && !after.visibleButton(ALLOW), "a decided blob posts nothing on reload and shows the expired line", after.sent.length);
}
{
  // Deny.
  const p = open({ hash: HASH, answers: [[200, ASK], [200, { redirect: "https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s" }]] });
  await p.settle();
  p.click(DENY);
  await p.settle();
  ok(p.sent.length === 2 && JSON.stringify(p.sent[1].body) === '{"allow":false}' && JSON.stringify(p.replaced) === JSON.stringify(["https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s"]), "Deny POSTs { allow: false } and goes to Claude's return address", p.replaced);
}
// Addresses the page refuses to go to.
for (const [label, yes, answer] of [
  ["a complete address on another path", true, { complete: "https://connector.example/oauth/complete/extra?req=1" }],
  ["a complete address on another path (a look alike)", true, { complete: "https://connector.example/x/oauth/complete" }],
  ["a complete address that is not https", true, { complete: "http://connector.example/oauth/complete?req=1" }],
  ["a complete address that is a script", true, { complete: "javascript:alert(1)//oauth/complete" }],
  ["a complete address that is not text", true, { complete: { href: "https://connector.example/oauth/complete" } }],
  ["no complete address", true, {}],
  ["a redirect to another host", false, { redirect: "https://evil.example/api/mcp/auth_callback?error=access_denied" }],
  ["a redirect to a look alike host", false, { redirect: "https://claude.ai.evil.example/api/mcp/auth_callback?x=1" }],
  ["a redirect to another path of claude.ai", false, { redirect: "https://claude.ai/login?next=x" }],
  ["a redirect given for Allow", true, { redirect: "https://claude.ai/api/mcp/auth_callback?x=1" }],
  ["a complete address given for Deny", false, { complete: "https://connector.example/oauth/complete?req=1" }]
]) {
  const p = open({ hash: HASH, answers: [[200, ASK], [200, answer]] });
  await p.settle();
  p.click(yes ? ALLOW : DENY);
  await p.settle();
  ok(p.replaced.length === 0 && p.navigated.length === 0 && says(p, "busy"), label + " is refused with the busy line: the page goes nowhere", p.replaced);
}
// Each answer of the request route.
for (const [status, body, line] of [[401, { error: "sign_in_again", code: "sign_in_again" }, "signIn"], [401, undefined, "signIn"], [400, { error: "bad" }, "expired"], [403, { error: "forbidden" }, "owner"], [429, { error: "busy" }, "busy"],
  [404, null, "busy"], [500, null, "busy"], [200, null, "busy"], [200, { business_name: "no id" }, "busy"], [302, { id: "req_1" }, "busy"]]) {
  const p = open({ hash: HASH, answers: [[status, body]] });
  await p.settle();
  ok(says(p, line) && !p.visibleButton(ALLOW) && p.session.getItem("apex_claude_req:req_1") === null, "the request route answering " + status + (body && body.code ? " " + body.code : "") + " shows the " + line + " line, and nothing is kept", p.text().slice(0, 120));
}
{
  const p = open({ hash: HASH, failFetch: true });
  await p.settle();
  ok(says(p, "busy"), "a request that cannot be sent shows the busy line");
  // Each answer of the decision route.
  for (const [status, line] of [[401, "signIn"], [400, "expired"], [403, "owner"], [429, "busy"], [500, "busy"]]) {
    const d = open({ hash: HASH, answers: [[200, ASK], [status, { error: "x" }]] });
    await d.settle();
    d.click(ALLOW);
    await d.settle();
    ok(says(d, line) && d.replaced.length === 0, "the decision route answering " + status + " shows the " + line + " line and goes nowhere");
  }
}
{
  // No session.
  const p = open({ hash: HASH, token: null, answers: [[200, ASK]] });
  await p.settle();
  ok(p.sent.length === 0 && says(p, "signIn") && p.visibleButton(AGAIN) && p.visibleButton(OPEN), "with no session nothing is sent: the sign in line, Open Apex and Try again", p.text().slice(0, 160));
  const link = p.buttons().filter((b) => b.textContent === OPEN)[0];
  ok(link.tagName === "A" && link.getAttribute("href") === "index.html" && link.getAttribute("target") === "_blank" && link.getAttribute("rel") === "noopener", "Open Apex is a link to index.html that opens in a new tab with rel noopener");
  p.click(AGAIN);
  await p.settle();
  ok(p.sent.length === 0 && says(p, "signIn"), "Try again with still no session sends nothing");
  p.local.setItem("apex_client_token", "tok_new");
  p.click(AGAIN);
  await p.settle();
  ok(p.sent.length === 1 && p.sent[0].auth === "Bearer tok_new" && p.visibleButton(ALLOW), "after signing in in another tab, Try again sends the request and shows the ask");
  // A sign in that is too old.
  const old = open({ hash: HASH, answers: [[401, { code: "sign_in_again" }], [200, ASK]] });
  await old.settle();
  ok(says(old, "signIn") && old.visibleButton(AGAIN), "401 sign_in_again shows the sign in line with Try again");
  old.click(AGAIN);
  await old.settle();
  ok(old.sent.length === 2 && old.visibleButton(ALLOW), "and Try again asks once more");
}
{
  // A framed page.
  const p = open({ hash: HASH, framed: true, answers: [[200, ASK]] });
  await p.settle();
  ok(p.text() === "" && p.buttons().length === 0 && p.sent.length === 0 && p.history.calls.length === 0 && p.session.map.size === 0, "a framed page shows nothing, sends nothing and keeps nothing");
  // A request that is missing, unreadable or for another app.
  for (const [label, hash, line] of [["no fragment", "", "browser"], ["no g", "#p=" + b64(GOOD), "browser"], ["no p", "#g=tag", "browser"], ["a p that is not base64url JSON", "#p=%%%&g=tag", "browser"], ["a p that is not JSON", "#p=" + Buffer.from("hello").toString("base64url") + "&g=tag", "browser"],
    ["a p with no id", "#p=" + b64({ redirect_uri: GOOD.redirect_uri }) + "&g=tag", "browser"], ["a p whose id is not plain", "#p=" + b64({ id: "a/b", redirect_uri: GOOD.redirect_uri }) + "&g=tag", "browser"],
    ["a return address that is not claude.ai", "#p=" + b64({ id: "req_2", redirect_uri: "https://evil.example/cb" }) + "&g=tag", "app"], ["a look alike return address", "#p=" + b64({ id: "req_2", redirect_uri: "https://claude.ai.evil.example/cb" }) + "&g=tag", "app"],
    ["an http return address", "#p=" + b64({ id: "req_2", redirect_uri: "http://claude.ai/cb" }) + "&g=tag", "app"]]) {
    const q = open({ hash: hash, answers: [[200, ASK]] });
    await q.settle();
    ok(says(q, line) && q.sent.length === 0 && !q.visibleButton(ALLOW), label + ": the " + line + " line, and nothing is sent", q.text().slice(0, 100));
  }
  // Text of the server is shown as text.
  const x = open({ hash: HASH, answers: [[200, Object.assign({}, ASK, { business_name: "<img src=x onerror=1> & Co" })]] });
  await x.settle();
  ok(x.text().indexOf("<img src=x onerror=1> & Co") !== -1 && x.all().every((n) => n.tagName !== "IMG"), "a business name is shown as plain text, never as markup");
}

T.done();
