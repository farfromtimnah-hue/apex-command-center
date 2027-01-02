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
    // Security review 2026-12-07: the page no longer says "Claude can only read" (the connection can draft where the owner
    // turns that on), and it carries the warning the research asked for.
    ["Claude can look, and it can add or change things only in the areas where you choose that in Settings. Claude never sends, charges, signs or deletes anything.", "O Claude pode ver, e só pode criar ou alterar nas áreas em que você escolher isso nos Ajustes. O Claude nunca envia, cobra, assina nem apaga nada."],
    ["Only allow this if you started it in Claude just now.", "Só permita se você acabou de iniciar isto no Claude."],
    ["Claude sees nothing until you turn areas on in Settings.", "O Claude não vê nada até você liberar as áreas nos Ajustes."],
    ["Never forward or share the address of this page or of the next one.", "Nunca encaminhe nem compartilhe o endereço desta página nem o da próxima."],
    ["Allow", "Permitir"], ["Deny", "Recusar"], ["Try again", "Tentar de novo"], ["Open Apex", "Abrir a Apex"],
    ["Sign in to Apex in a new tab, then come back to this tab and press Try again.", "Entre na Apex em uma nova aba, depois volte para esta aba e toque em Tentar de novo."],
    ["This request has expired. Start again from Claude.", "Este pedido expirou. Comece novamente pelo Claude."],
    ["Your access does not let you connect Claude. The owner can change that in Apex.", "Seu acesso não permite conectar o Claude. Quem é dono ou dona pode mudar isso na Apex."],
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
  const history = { calls: [], replaceState: function (a, b, c) { if (o.noReplaceState) { throw new Error("not allowed"); } history.calls.push([a, b, c]); location.hash = ""; } };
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
  owner: two("Your access does not let you connect Claude. The owner can change that in Apex.", "Seu acesso não permite conectar o Claude. Quem é dono ou dona pode mudar isso na Apex."),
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
  // Build A (2026-12-29, part 1) changed this rule on purpose: the answer now says whether the return address is on the person's own computer, and the page keeps that one more key. (Old list: id, business_name, signed_in_name, requested_at, app_name, return_host.)
  ok(JSON.stringify(Object.keys(kept)) === JSON.stringify(["id", "business_name", "signed_in_name", "requested_at", "app_name", "return_host", "loopback"]) && kept.loopback === false, "it keeps only id, business_name, signed_in_name, requested_at, app_name, return_host and loopback of the answer (loopback false unless the server said exactly true)", kept);
  const text = p.text();
  ok(["Claude (claude.ai) is asking to connect to your business.", "O Claude (claude.ai) está pedindo para se conectar à sua empresa.", "Claude (claude.ai)", "claude.ai", "Business", "Empresa", "Pat's Roofing", "Signed in as", "Conectado como", "Pat Owner", "Asked at", "Pedido às",
    "Claude can look, and it can add or change things only in the areas where you choose that in Settings. Claude never sends, charges, signs or deletes anything.", "O Claude pode ver, e só pode criar ou alterar nas áreas em que você escolher isso nos Ajustes. O Claude nunca envia, cobra, assina nem apaga nada.",
    "Only allow this if you started it in Claude just now.", "Só permita se você acabou de iniciar isto no Claude.", "Claude sees nothing until you turn areas on in Settings.", "O Claude não vê nada até você liberar as áreas nos Ajustes.",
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
  // A browser that refuses history.replaceState: the request still leaves the address.
  const p = open({ hash: HASH, answers: [[200, ASK]], noReplaceState: true });
  await p.settle();
  ok(p.location.hash === "" && p.history.calls.length === 0 && p.visibleButton(ALLOW) && p.sent.length === 1, "when history.replaceState is refused the fragment is emptied another way, and the page still works", p.location.hash);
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


// ======================================================================
// BUILD A (2026-12-29), part 1. The Allow page for Claude Code: the real return address, who the app says it is,
// and the extra warning for an address on the person's own computer.
// ======================================================================
{
  const LOOP = "http://localhost:3118/callback";
  const GOOD_CODE = { id: "req_9", redirect_uri: LOOP, state: "s" };
  const HASH_CODE = "#p=" + b64(GOOD_CODE) + "&g=TAGtag_-123";
  const ASK_CODE = { id: "req_9", business_name: "Pat's Roofing", signed_in_name: "Pat Owner", requested_at: "2026-12-07T15:00:00.000Z", app_name: "Claude Code", return_host: LOOP, loopback: true };
  const WARN_EN = "This will return to an app on your own computer. Press Allow only if you just started this from Claude Code on this computer.";
  const WARN_PT = "Isto vai voltar para um aplicativo no seu próprio computador. Toque em Permitir só se você acabou de iniciar isto pelo Claude Code neste computador.";
  ok(pageScript.indexOf('["' + js(WARN_EN) + '", "' + js(WARN_PT) + '"]') !== -1, "the page holds the loopback warning, English then Portuguese with accents, exactly");
  ok(pageScript.indexOf('["' + js("Claude Code is asking to connect to your business.") + '", "' + js("O Claude Code está pedindo para se conectar à sua empresa.") + '"]') !== -1, "and the line that says Claude Code is asking");
  const p = open({ hash: HASH_CODE, answers: [[200, ASK_CODE], [200, { redirect: LOOP + "?error=access_denied&iss=https%3A%2F%2Fconnector.example&state=s" }]] });
  await p.settle();
  const text = p.text();
  ok(p.sent.length === 1 && ["Claude Code is asking to connect to your business.", "O Claude Code está pedindo para se conectar à sua empresa.", "Claude Code", LOOP, WARN_EN, WARN_PT, "Pat's Roofing"].every((t) => text.indexOf(t) !== -1) && p.visibleButton(ALLOW) && p.visibleButton(DENY),
    "a Claude Code request: the page names Claude Code, shows the real return address with its port, and shows the warning in both languages", text.slice(0, 300));
  ok(text.indexOf("Claude (claude.ai)") === -1 && text.indexOf("claude.ai") === -1, "it does not say claude.ai anywhere for a Claude Code request");
  const kept = JSON.parse(p.session.getItem("apex_claude_req:req_9"));
  ok(kept.loopback === true && kept.return_host === LOOP, "the reload shows the same warning from what it kept", kept);
  const again = open({ session: p.session, answers: [] });
  await again.settle();
  ok(again.sent.length === 0 && again.text().indexOf(WARN_EN) !== -1 && again.text().indexOf(LOOP) !== -1, "(a page loaded again with the same request posts nothing and still warns)");
  p.click(DENY);
  await p.settle();
  ok(JSON.stringify(p.replaced) === JSON.stringify([LOOP + "?error=access_denied&iss=https%3A%2F%2Fconnector.example&state=s"]), "Deny goes back to the exact loopback address of this request", p.replaced);
  // The claude.ai page never shows the loopback warning, whatever the answer says beyond the exact true.
  for (const flag of [undefined, false, "true", 1, null]) {
    const q = open({ hash: HASH, answers: [[200, Object.assign({}, ASK, flag === undefined ? {} : { loopback: flag })]] });
    await q.settle();
    ok(q.text().indexOf(WARN_EN) === -1 && q.text().indexOf(WARN_PT) === -1 && q.text().indexOf("Claude (claude.ai) is asking to connect to your business.") !== -1, "a claude.ai request with loopback " + JSON.stringify(flag) + " in the answer shows no loopback warning");
  }
  // A loopback request ALWAYS warns, even when the answer forgot to say so: the page reads the address of its own request.
  const quiet = open({ hash: HASH_CODE, answers: [[200, Object.assign({}, ASK_CODE, { loopback: false, app_name: "Claude (claude.ai)", return_host: "claude.ai" })]] });
  await quiet.settle();
  ok(quiet.text().indexOf(WARN_EN) !== -1 && quiet.text().indexOf(LOOP) !== -1, "a loopback request warns and shows its own address even when the answer says claude.ai and loopback false", quiet.text().slice(0, 200));
  // Where Deny may go: only the exact address of this request.
  for (const [label, hash, to] of [["another port", HASH_CODE, "http://localhost:3119/callback?error=access_denied"], ["the other loopback host", HASH_CODE, "http://127.0.0.1:3118/callback?error=access_denied"],
    ["a look alike host", HASH_CODE, "http://localhost:3118.evil.example/callback?error=access_denied"], ["the address with more path", HASH_CODE, LOOP + "/x?error=access_denied"], ["the address with no question mark", HASH_CODE, LOOP],
    ["claude.ai, for a loopback request", HASH_CODE, "https://claude.ai/api/mcp/auth_callback?error=access_denied"], ["a loopback address, for a claude.ai request", HASH, LOOP + "?error=access_denied"],
    ["a script address", HASH_CODE, "javascript:alert(1)//localhost:3118/callback?x"]]) {
    const q = open({ hash: hash, answers: [[200, hash === HASH ? ASK : ASK_CODE], [200, { redirect: to }]] });
    await q.settle();
    q.click(DENY);
    await q.settle();
    ok(q.replaced.length === 0 && q.navigated.length === 0 && says(q, "busy"), "Deny answered with " + label + " is refused with the busy line: the page goes nowhere", q.replaced);
  }
  // A request whose return address is not one of the two exact shapes is for another app: nothing is sent.
  for (const uri of ["http://localhost/callback", "http://localhost:80/callback", "http://localhost:3118/callback/", "http://localhost:3118/callback?x=1", "http://localhost:3118/cb", "http://LOCALHOST:3118/callback", "https://localhost:3118/callback",
    "http://localhost.evil.com:3118/callback", "http://localhost@evil.com/callback", "http://127.0.0.1.evil.com:3118/callback", "http://127.0.0.2:3118/callback", "http://0.0.0.0:3118/callback", "http://[::1]:3118/callback", "http://localhost:65536/callback",
    "http://localhost:3118/callback\n", " http://localhost:3118/callback", "https://claude.ai/api/mcp/auth_callback/", "https://claude.ai/api/mcp/auth_callback?x=1", "https://claude.ai/login", "https://claude.ai.evil.example/api/mcp/auth_callback"]) {
    const q = open({ hash: "#p=" + b64({ id: "req_3", redirect_uri: uri }) + "&g=tag", answers: [[200, ASK_CODE]] });
    await q.settle();
    ok(says(q, "app") && q.sent.length === 0 && !q.visibleButton(ALLOW), "a request with the return address " + JSON.stringify(uri) + ": the app line, and nothing is sent");
  }
  for (const uri of ["http://127.0.0.1:1024/callback", "http://localhost:65535/callback"]) {
    const q = open({ hash: "#p=" + b64({ id: "req_4", redirect_uri: uri }) + "&g=tag", answers: [[200, Object.assign({}, ASK_CODE, { id: "req_4", return_host: uri })]] });
    await q.settle();
    ok(q.sent.length === 1 && q.visibleButton(ALLOW) && q.text().indexOf(uri) !== -1 && q.text().indexOf(WARN_EN) !== -1, "a request with the return address " + uri + " is asked, with the warning");
  }
  // Every value that came from the server or from the request is put on the page as text.
  const PLANT = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const x = open({ hash: HASH_CODE, answers: [[200, Object.assign({}, ASK_CODE, { app_name: PLANT, return_host: PLANT, business_name: PLANT, signed_in_name: PLANT })]] });
  await x.settle();
  ok(x.text().split(PLANT).length === 3 && x.all().every((n) => n.tagName !== "IMG" && n.tagName !== "SCRIPT"), "a planted img with onerror and a planted script tag in the business and the signed in name are shown as plain text, never as markup", x.text().slice(0, 200));
  ok(x.text().indexOf(LOOP) !== -1 && x.text().indexOf("Claude Code is asking") !== -1, "and for a loopback request the app and the address shown are the request's own, not the ones the answer planted");
  const y = open({ hash: HASH, answers: [[200, Object.assign({}, ASK, { app_name: PLANT, return_host: PLANT, business_name: PLANT, signed_in_name: PLANT })]] });
  await y.settle();
  ok(y.text().split(PLANT).length === 5 && y.all().every((n) => n.tagName !== "IMG" && n.tagName !== "SCRIPT"), "for a claude.ai request the same planted text in the app name, the return host, the business and the signed in name is shown as plain text four times, never as markup", y.text().slice(0, 200));
  ok(/\^http:\\\/\\\/\(\?:localhost\|127\\\.0\\\.0\\\.1\):/.test(pageScript) && /\\\/callback\$\//.test(pageScript), "the page checks a loopback address with the same one anchored pattern as the Worker");
}

// ======================================================================
// 3. The owner's card in portal.html and in its iOS copy: the source.
// ======================================================================
const portal = read("portal.html");
const iosPortal = read("ios/App/App/public/portal.html");
const cutCard = (src) => { const a = src.indexOf("    // BEGIN CLAUDE CARD\n"), b = src.indexOf("    // END CLAUDE CARD\n"); return a !== -1 && b > a ? src.slice(a, b) : ""; };
const cardScript = cutCard(portal);
const CARD_MARKUP = '        <div id="claudeCardWrap"></div>\n      </div>\n\n      <div id="tabXray" hidden>';
{
  ok(cardScript.length > 2000 && cutCard(iosPortal) === cardScript, "the card's script exists in both portal.html copies, the same text in each");
  ok(portal.split("// BEGIN CLAUDE CARD").length === 2 && iosPortal.split("// BEGIN CLAUDE CARD").length === 2, "once in each");
  for (const [label, src] of [["portal.html", portal], ["the iOS copy", iosPortal]]) {
    ok(src.split('id="claudeCardWrap"').length === 2 && src.indexOf(CARD_MARKUP) !== -1, label + ": the card's place is the last thing in the Settings section, after its last card");
    const settings = src.slice(src.indexOf('<div id="tabWorksched" hidden>'), src.indexOf('<div id="tabXray" hidden>'));
    ok(settings.indexOf('id="claudeCardWrap"') > settings.lastIndexOf('class="content-card"') && settings.indexOf('id="claudeCardWrap"') > settings.indexOf("supportOpen()"), label + ": it comes after the support card");
    ok(src.split('if (tab === "worksched") { loadWorkSettings(); claudeCardMount(); }').length === 2 && src.split("claudeCardMount(").length === 4, label + ": the card is asked for when the Settings tab opens, and from nowhere else but its own redraw", src.split("claudeCardMount(").length);
  }
  scan("the card's script", cardScript);
  scan("the card's markup", '<div id="claudeCardWrap"></div>');
  ok(!/[^\x00-\x7f]/.test(cardScript), "the card's script is plain ASCII: accents are \\u escapes");
  const K2 = [["Claude", "Claude"], ["Connected", "Conectado"], ["Not connected", "Não conectado"], ["Connected on", "Conectado em"], ["Approved by", "Aprovado por"], ["What Claude can do", "O que o Claude pode fazer"],
    // Actions build: the levels of an area replace Yes and No.
    ["No access", "Sem acesso"], ["Look", "Ver"], ["Look and draft", "Ver e criar rascunhos"], ["Make drafts", "Criar rascunhos"], ["Not available yet", "Ainda não disponível"],
    ["Claude never sends, charges, signs or deletes anything. You do those in Apex.", "O Claude nunca envia, cobra, assina nem apaga nada. Você faz isso no Apex."],
    ["Claude sees nothing until you turn areas on here.", "O Claude não vê nada até você liberar as áreas aqui."], ["To connect, add this address in Claude:", "Para conectar, adicione este endereço no Claude:"],
    ["Disconnect", "Desconectar"], ["Press again to disconnect", "Toque de novo para desconectar"], ["Cancel", "Cancelar"], ["Disconnected.", "Desconectado."], ["Saved.", "Salvo."],
    ["Too busy right now. Try again in a few minutes.", "Muito movimento agora. Tente de novo em alguns minutos."]];
  for (const [en, pt] of K2) {
    ok(cardScript.indexOf('["' + js(en) + '", "' + js(pt) + '"]') !== -1, "the card holds the line, English then Portuguese, exactly: " + en);
  }
  // The labels are the labels of the app's own menu (actions build: invoices and contracts added, with their levels).
  for (const [key, en, pt, tab, levels] of [["leads", "Pipeline", "Pipeline", "gmcrm", '["off", "look", "draft"]'], ["calendar", "Calendar", "Agenda", "gmcalendar", '["off", "look", "draft"]'],
    ["projects", "Projects", "Projetos", "gmjobs", '["off", "look", "draft"]'], ["estimates", "Estimates", "Orçamentos", "gmestimates", '["off", "look", "draft"]'], ["invoices", "Invoices", "Faturas", "gminvoices", '["off", "draftOnly"]'],
    ["documents", "Contracts", "Contratos", "gmcontracts", "[]"], ["prices", "Pricing", "Preços", "gmpricing", '["off", "look"]'], ["finances", "Finances", "Financeiro", "gmfinance", '["off", "look"]']]) {
    const menu = new RegExp('\\{ tab: "' + tab + '",\\s+icon: "[a-z-]+",\\s+labelPt: "' + js(pt).replace(/\\/g, "\\\\") + '",\\s+labelEn: "' + en + '"').test(portal);
    ok(menu && cardScript.indexOf('{ key: "' + key + '", label: ["' + en + '", "' + js(pt) + '"], levels: ' + levels + ' }') !== -1, "the area " + key + " carries the menu's own label and its levels: " + en + " | " + pt + " " + levels);
  }
  ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(cardScript), "the card puts text in only through textContent");
  ok(!/\bfetch\(/.test(cardScript.replace(/apiFetch\(/g, "")) && (cardScript.match(/apiFetch\(/g) || []).length === 3, "the card talks to the server only through the portal's apiFetch, in three places (read, save, disconnect)");
  ok(/hour12: true/.test(cardScript) && !/timeZone/.test(cardScript), "the connected time is on a 12 hour clock in the device's own time zone");
}

// ======================================================================
// 4. The owner's card: behaviour (the real script text, a fake apiFetch).
// ======================================================================
const CONNECTED = { enabled: true, address: "https://connector.example/mcp", connected: true, connected_at: "2026-12-07T15:00:00.000Z", approver_name: "Pat Owner", last_used_at: null,
  switches: { leads: false, calendar: false, projects: false, estimates: false, prices: false, finances: false, invoices: false, documents: false,
    leads_draft: false, calendar_draft: false, projects_draft: false, estimates_draft: false, invoices_draft: false, documents_draft: false }, log: [] };
const NOT_CONNECTED = { enabled: true, address: "https://connector.example/mcp", connected: false };
// answers: in order, [status, json] or "throw".
function openCard(answers) {
  const sent = [];
  const left = answers.slice();
  const apiFetch = function (path, opts) {
    sent.push({ path: path, method: (opts && opts.method) || "GET", body: opts && opts.body });
    const a = left.length ? left.shift() : [500, null];
    if (a === "throw") { return Promise.reject(new Error("offline")); }
    return Promise.resolve({ status: a[0], ok: a[0] >= 200 && a[0] < 300, json: () => (a[1] === undefined ? Promise.reject(new Error("no json")) : Promise.resolve(a[1])) });
  };
  const p = loadPage(['var w = document.createElement("div"); w.id = "claudeCardWrap"; document.body.appendChild(w);', cardScript + "\nwindow.claudeCardMount = claudeCardMount;"], { apiFetch: apiFetch, clientId: "client-1", Intl: Intl, Date: Date });
  return Object.assign(p, { sent: sent, mount: () => p.win.claudeCardMount() });
}
const OFF = "No access Sem acesso", LOOK = "Look Ver", DRAFT = "Look and draft Ver e criar rascunhos", DRAFTS = "Make drafts Criar rascunhos";
const LEVEL_OF = { off: OFF, look: LOOK, draft: DRAFT, draftOnly: DRAFTS };
const LEVEL_KEYS = { leads: ["off", "look", "draft"], calendar: ["off", "look", "draft"], projects: ["off", "look", "draft"], estimates: ["off", "look", "draft"], invoices: ["off", "draftOnly"], prices: ["off", "look"], finances: ["off", "look"] };
const DISCONNECT = "Disconnect Desconectar", AGAIN_D = "Press again to disconnect Toque de novo para desconectar", CANCEL = "Cancel Cancelar";
const BUSY = "Too busy right now. Try again in a few minutes. Muito movimento agora. Tente de novo em alguns minutos.";
const area = (p, key, label) => p.buttons().filter((b) => b.getAttribute("data-claude-area") === key && b.textContent === label)[0];
// The level each area shows as chosen, in card order; "?" when not exactly one button is pressed.
const pressed = (p) => Object.keys(LEVEL_KEYS).map((k) => { const on = LEVEL_KEYS[k].filter((l) => area(p, k, LEVEL_OF[l]).getAttribute("aria-pressed") === "true"); return on.length === 1 ? on[0] : "?"; }).join(" ");
const ALL_OFF = "off off off off off off off";

// Not drawn.
for (const [label, answer] of [["403", [403, { error: "forbidden" }]], ["401", [401, { error: "x" }]], ["404", [404, { error: "not_found" }]], ["429", [429, { error: "busy" }]], ["503", [503, null]], ["200 enabled false", [200, { enabled: false }]],
  ["200 with no enabled", [200, { connected: true, switches: {} }]], ["200 enabled \"true\" as text", [200, { enabled: "true", connected: true }]], ["200 with no body", [200, null]], ["200 that is not JSON", [200, undefined]], ["a request that fails", "throw"]]) {
  const p = openCard([answer]);
  await p.mount();
  await p.settle();
  ok(p.text() === "" && p.buttons().length === 0 && p.doc.getElementById("claudeCard") === null && p.sent.length === 1, "the card is not drawn for " + label + ": nothing is shown", p.text().slice(0, 80));
}
{
  // Connected.
  const p = openCard([[200, CONNECTED], [200, { ok: true }], [429, { error: "busy" }], "throw", [200, { ok: true }], [200, { ok: true }]]);
  await p.mount();
  await p.settle();
  ok(p.sent.length === 1 && p.sent[0].path === "/api/clients/client-1/claude" && p.sent[0].method === "GET", "the card asks GET /api/clients/<the portal's client id>/claude");
  const text = p.text();
  ok(["Claude", "Connected", "Conectado", "Connected on", "Conectado em", "Approved by", "Aprovado por", "Pat Owner", "What Claude can do", "O que o Claude pode fazer", "Pipeline", "Calendar", "Agenda", "Projects", "Projetos", "Estimates", "Orçamentos", "Pricing", "Preços", "Finances", "Financeiro",
    "Invoices", "Faturas", "Contracts", "Contratos", "Not available yet", "Claude never sends, charges, signs or deletes anything.",
    "Claude sees nothing until you turn areas on here.", "O Claude não vê nada até você liberar as áreas aqui."].every((t) => text.indexOf(t) !== -1) && text.indexOf("Not connected") === -1 && text.indexOf("To connect, add this address") === -1 && text.indexOf("connector.example") === -1,
    "connected: the status, the connected time, the approver, the areas, the never line, the line about areas; not the address line", text.slice(0, 200));
  ok(/Dec 7, 2026/.test(text) && /\b(AM|PM)\b/.test(text) && text.indexOf("2026-12-07T15") === -1, "the connected time is on a 12 hour clock, not the stored text");
  ok(p.buttons().length === 19 && pressed(p) === ALL_OFF && p.visibleButton(DISCONNECT), "seven areas with their levels (contracts has none yet), every one No access for a new connection, and Disconnect", pressed(p));
  ok(p.buttons().filter((b) => b.getAttribute("data-claude-area") === "documents").length === 0, "contracts shows Not available yet and no button");
  // A level press.
  area(p, "calendar", OFF).click();
  await p.settle();
  ok(p.sent.length === 1, "pressing the level an area already has sends nothing");
  area(p, "calendar", LOOK).click();
  area(p, "leads", LOOK).click();
  await p.settle();
  ok(p.sent.length === 2 && p.sent[1].path === "/api/clients/client-1/claude/controls" && p.sent[1].method === "PUT" && JSON.stringify(p.sent[1].body) === '{"calendar":true,"calendar_draft":false}', "Look sends PUT .../claude/controls with the area on and its draft off, and a second press while it is sent sends nothing", p.sent.slice(1));
  ok(pressed(p) === "off look off off off off off" && p.text().indexOf("Saved. Salvo.") !== -1, "200: the level stays and the card says Saved.", pressed(p));
  area(p, "finances", LOOK).click();
  await p.settle();
  ok(JSON.stringify(p.sent[2].body) === '{"finances":true}' && pressed(p) === "off look off off off off off" && p.text().indexOf(BUSY) !== -1 && p.text().indexOf("Saved.") === -1, "429: the level is put back and the busy line is shown (finances has no draft key)", pressed(p));
  area(p, "calendar", DRAFT).click();
  await p.settle();
  ok(JSON.stringify(p.sent[3].body) === '{"calendar_draft":true}' && pressed(p) === "off look off off off off off" && p.text().indexOf(BUSY) !== -1, "a save that cannot be sent: the level is put back and the busy line is shown");
  area(p, "calendar", DRAFT).click();
  await p.settle();
  ok(JSON.stringify(p.sent[4].body) === '{"calendar_draft":true}' && pressed(p) === "off draft off off off off off" && p.text().indexOf("Saved. Salvo.") !== -1, "Look and draft sends the ONE draft key (the server turns look on with it)");
  area(p, "calendar", OFF).click();
  await p.settle();
  ok(JSON.stringify(p.sent[5].body) === '{"calendar":false}' && pressed(p) === ALL_OFF, "No access sends the area off (the server turns its draft off with it)");
}
{
  // The switches as the server sent them; an approver with no name.
  const p = openCard([[200, Object.assign({}, CONNECTED, { approver_name: "", switches: { leads: true, leads_draft: true, calendar: false, calendar_draft: true, projects: true, estimates: false, invoices: true, invoices_draft: true, prices: 1, finances: "true" } })]]);
  await p.mount();
  await p.settle();
  ok(pressed(p) === "draft off look off draftOnly off off", "the levels are shown as the server sent them (only a real true counts; a draft without look is off)", pressed(p));
  ok(p.text().indexOf("Approved by") === -1 && p.text().indexOf("Aprovado por") === -1, "the approver line is left out when the name is empty");
  const x = openCard([[200, Object.assign({}, CONNECTED, { approver_name: "<b>Pat</b> & Co" })]]);
  await x.mount();
  await x.settle();
  ok(x.text().indexOf("<b>Pat</b> & Co") !== -1 && x.all().every((n) => n.tagName !== "B"), "a name is shown as plain text, never as markup");
}
{
  // Not connected.
  const p = openCard([[200, NOT_CONNECTED]]);
  await p.mount();
  await p.settle();
  const text = p.text();
  ok(text.indexOf("Not connected") !== -1 && text.indexOf("Não conectado") !== -1 && text.indexOf("To connect, add this address in Claude: Para conectar, adicione este endereço no Claude:") !== -1 && text.indexOf("https://connector.example/mcp") !== -1, "not connected: the status and the line with the address from the answer", text);
  ok(p.buttons().length === 0 && text.indexOf("What Claude can do") === -1, "and no switches, no Disconnect");
}
{
  // Disconnect: two presses.
  const p = openCard([[200, CONNECTED], [200, { ok: true }], [200, NOT_CONNECTED]]);
  await p.mount();
  await p.settle();
  p.click(DISCONNECT);
  await p.settle();
  ok(p.sent.length === 1 && p.visibleButton(AGAIN_D) && p.visibleButton(CANCEL) && !p.visibleButton(DISCONNECT), "the first press of Disconnect sends nothing: it shows Press again to disconnect and Cancel");
  p.click(CANCEL);
  await p.settle();
  ok(p.sent.length === 1 && p.visibleButton(DISCONNECT) && !p.visibleButton(AGAIN_D) && !p.visibleButton(CANCEL), "Cancel sends nothing and puts the Disconnect button back");
  p.click(DISCONNECT);
  const second = p.click(AGAIN_D);
  second.click();
  await p.settle();
  ok(p.sent.length === 3 && p.sent[1].path === "/api/clients/client-1/claude/connection" && p.sent[1].method === "DELETE" && p.sent[1].body === undefined, "the second press sends DELETE .../claude/connection once (a third press while it is sent sends nothing)", p.sent.slice(1));
  ok(p.sent[2].path === "/api/clients/client-1/claude" && p.sent[2].method === "GET" && p.text().indexOf("Disconnected. Desconectado.") !== -1 && p.text().indexOf("Not connected") !== -1 && p.buttons().length === 0, "200: the card says Disconnected. and is drawn again from a new GET", p.text());
  // A disconnect that fails.
  for (const answer of [[429, { error: "busy" }], [403, { error: "forbidden" }], "throw"]) {
    const q = openCard([[200, CONNECTED], answer]);
    await q.mount();
    await q.settle();
    q.click(DISCONNECT);
    q.click(AGAIN_D);
    await q.settle();
    ok(q.sent.length === 2 && q.text().indexOf(BUSY) !== -1 && q.visibleButton(DISCONNECT) && q.text().indexOf("Connected Conectado") !== -1, "a disconnect answered " + (answer === "throw" ? "by a failure" : answer[0]) + " shows the busy line and the card stays");
  }
}

// ======================================================================
// BUILD A (2026-12-29), part 2. The card with TWO connections of one person (Claude, and Claude Code):
// one block for each, each with its own switches and its own Disconnect, and Disconnect all for the person.
// The component copied is the card's own connection block (claudeCardConnection).
// ======================================================================
{
  // The label was "Claude Code on this computer" / "Claude Code neste computador" (review N5, 2026-12-29: the card is mostly read on a phone, where that is wrong).
  ok(cardScript.indexOf("on this computer") === -1 && cardScript.indexOf("neste computador") === -1, "the card no longer says on this computer, in either language");
  for (const [en, pt] of [["Claude Code", "Claude Code"], ["Disconnect all", "Desconectar tudo"], ["Press again to disconnect all", "Toque de novo para desconectar tudo"]]) {
    ok(cardScript.indexOf('["' + js(en) + '", "' + js(pt) + '"]') !== -1, "the card holds the line, English then Portuguese, exactly: " + en);
  }
  const noSwitches = CONNECTED.switches;
  const TWO = Object.assign({}, CONNECTED, { connections: [
    { id: "aic_web", app: "claude", connected_at: "2026-12-07T15:00:00.000Z", approver_name: "Pat Owner", last_used_at: "", switches: noSwitches },
    { id: "aic_code", app: "code", connected_at: "2026-12-08T16:30:00.000Z", approver_name: "Pat Owner", last_used_at: "", switches: Object.assign({}, noSwitches, { leads: true }) }] });
  const CODE_LABEL = "Claude Code Claude Code";
  const ALL = "Disconnect all Desconectar tudo", AGAIN_ALL = "Press again to disconnect all Toque de novo para desconectar tudo";
  const p = openCard([[200, TWO], [200, { ok: true }], [200, { ok: true }], [200, { ok: true }], [200, NOT_CONNECTED]]);
  await p.mount();
  await p.settle();
  const text = p.text();
  ok(text.indexOf(CODE_LABEL) !== -1 && /Dec 7, 2026/.test(text) && /Dec 8, 2026/.test(text), "two connections: the card names Claude Code and shows the day each was connected", text.slice(0, 300));
  const of = (key, label) => p.buttons().filter((b) => b.getAttribute("data-claude-area") === key && b.textContent === label);
  ok(p.buttons().length === 39 && of("leads", LOOK).length === 2 && p.buttons().filter((b) => b.textContent === DISCONNECT).length === 2 && p.buttons().filter((b) => b.textContent === ALL).length === 1,
    "each connection has its own 18 level buttons and its own Disconnect, and there is ONE Disconnect all (39 buttons)", p.buttons().length);
  ok(of("leads", LOOK)[0].getAttribute("aria-pressed") === "false" && of("leads", LOOK)[1].getAttribute("aria-pressed") === "true", "each block shows its own switches (Pipeline is Look only for Claude Code here)");
  of("calendar", LOOK)[1].click();
  await p.settle();
  ok(p.sent.length === 2 && p.sent[1].path === "/api/clients/client-1/claude/controls?connection=aic_code" && p.sent[1].method === "PUT" && JSON.stringify(p.sent[1].body) === '{"calendar":true,"calendar_draft":false}', "a level pressed in the Claude Code block is saved for THAT connection, by its id", p.sent[1]);
  of("projects", LOOK)[0].click();
  await p.settle();
  ok(p.sent.length === 3 && p.sent[2].path === "/api/clients/client-1/claude/controls?connection=aic_web", "a level pressed in the Claude block is saved for that connection, by its id", p.sent[2]);
  ok(of("projects", LOOK)[1].getAttribute("aria-pressed") === "false" && of("calendar", LOOK)[0].getAttribute("aria-pressed") === "false", "and the other block does not move");
  // Disconnect all: two presses, and it ends everything for this person only.
  p.click(ALL);
  await p.settle();
  ok(p.sent.length === 3 && p.visibleButton(AGAIN_ALL) && !p.visibleButton(ALL), "the first press of Disconnect all sends nothing: it shows Press again to disconnect all and Cancel");
  p.click(AGAIN_ALL);
  await p.settle();
  ok(p.sent.length === 5 && p.sent[3].path === "/api/clients/client-1/claude/connection?mine=1" && p.sent[3].method === "DELETE" && p.sent[4].method === "GET" && p.text().indexOf("Disconnected. Desconectado.") !== -1, "the second press sends DELETE .../claude/connection?mine=1 once, then the card is read again", p.sent.slice(3));
  // One block's own Disconnect ends that one connection.
  const q = openCard([[200, TWO], [200, { ok: true }], [200, Object.assign({}, TWO, { connections: [TWO.connections[0]] })]]);
  await q.mount();
  await q.settle();
  q.buttons().filter((b) => b.textContent === DISCONNECT)[1].click();
  await q.settle();
  q.click(AGAIN_D);
  await q.settle();
  ok(q.sent.length === 3 && q.sent[1].path === "/api/clients/client-1/claude/connection?connection=aic_code" && q.sent[1].method === "DELETE", "the Disconnect of the Claude Code block ends that connection by its id", q.sent[1]);
  ok(q.buttons().filter((b) => b.textContent === DISCONNECT).length === 1 && q.buttons().filter((b) => b.textContent === ALL).length === 0 && q.buttons().length === 19 && q.text().indexOf(CODE_LABEL) === -1, "with one connection left there is one block, addressed by its id, and no Disconnect all", q.buttons().length);
  q.buttons().filter((b) => b.getAttribute("data-claude-area") === "leads" && b.textContent === LOOK)[0].click();
  await q.settle();
  ok(q.sent[3].path === "/api/clients/client-1/claude/controls?connection=aic_web", "(its switches are saved by its id too)", q.sent[3]);
  // Other people's connections say which app.
  const o = openCard([[200, Object.assign({}, TWO, { others: [{ id: "aic_p", name: "Pat Partner", app: "code", connected_at: "2026-12-08T16:30:00.000Z", switches: noSwitches }] })]]);
  await o.mount();
  await o.settle();
  ok(o.text().indexOf("Pat Partner") !== -1 && o.text().split(CODE_LABEL).length === 3, "another person's Claude Code connection is named as Claude Code too");
  // Every value of the answer goes on the page as text, and an id goes into an address encoded.
  const PLANT = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const x = openCard([[200, Object.assign({}, CONNECTED, { connections: [{ id: "a b&c=d/e?f#g", app: PLANT, connected_at: PLANT, approver_name: PLANT, last_used_at: PLANT, switches: noSwitches }],
    others: [{ id: "aic_p", name: PLANT, app: PLANT, connected_at: "x", switches: noSwitches }], log: [{ at: PLANT, tool: PLANT, result: PLANT, who: PLANT }] })], [200, { ok: true }]]);
  await x.mount();
  await x.settle();
  // (The test page's text reader shows a line's child spans, so the planted text counts for the two names; the log line and every other node are covered by the tag check.)
  ok(x.text().split(PLANT).length - 1 === 2 && x.all().every((n) => n.tagName !== "IMG" && n.tagName !== "SCRIPT") && x.all().length > 40, "a planted img with onerror and a planted script tag (a name, an app, a day, a log line) are shown as plain text, never as markup: no img and no script node exists", { shown: x.text().split(PLANT).length - 1, tags: [...new Set(x.all().map((n) => n.tagName))] });
  x.buttons().filter((b) => b.getAttribute("data-claude-area") === "leads" && b.textContent === LOOK)[0].click();
  await x.settle();
  ok(x.sent[1].path === "/api/clients/client-1/claude/controls?connection=" + encodeURIComponent("a b&c=d/e?f#g"), "a connection id is percent encoded into the address", x.sent[1].path);
  // An answer of an older Worker (no list of connections) is still drawn as before.
  const old = openCard([[200, CONNECTED], [200, { ok: true }]]);
  await old.mount();
  await old.settle();
  ok(old.buttons().length === 19 && old.buttons().filter((b) => b.textContent === ALL).length === 0, "an answer with no list of connections draws the one block as before");
  ok((cardScript.match(/apiFetch\(/g) || []).length === 3, "the card still talks to the server in three places (read, save, disconnect)");
}

// ======================================================================
// THE OWNER'S EMERGENCY CONTROL (2026-12-29): one button on the card, for the owner only, that ends EVERY Claude
// connection of the whole business. Two presses, never a pop up. The component copied is the card's own Disconnect
// (claudeCardLeave). The person's own Disconnect all and each block's own Disconnect stay.
// ======================================================================
{
  for (const [en, pt] of [["Disconnect everyone", "Desconectar todos"], ["Press again to disconnect everyone", "Toque de novo para desconectar todos"],
    ["Ends every Claude connection of this business, yours and everyone else's.", "Encerra todas as conex\u00f5es do Claude desta empresa, as suas e as de todas as outras pessoas."]]) {
    ok(cardScript.indexOf('["' + js(en) + '", "' + js(pt) + '"]') !== -1, "the card holds the line, English then Portuguese, exactly: " + en);
  }
  const openAs = function (role, answers) {
    const sent = [];
    const left = answers.slice();
    const apiFetch = function (path, opts) {
      sent.push({ path: path, method: (opts && opts.method) || "GET", body: opts && opts.body });
      const a = left.length ? left.shift() : [500, null];
      if (a === "throw") { return Promise.reject(new Error("offline")); }
      return Promise.resolve({ status: a[0], ok: a[0] >= 200 && a[0] < 300, json: () => Promise.resolve(a[1]) });
    };
    const globals = { apiFetch: apiFetch, clientId: "client-1", Intl: Intl, Date: Date };
    if (role !== undefined) { globals.portalLoginRole = role; }
    const p = loadPage(['var w = document.createElement("div"); w.id = "claudeCardWrap"; document.body.appendChild(w);', cardScript + "\nwindow.claudeCardMount = claudeCardMount;"], globals);
    return Object.assign(p, { sent: sent, mount: () => p.win.claudeCardMount() });
  };
  const EVERYONE = "Disconnect everyone Desconectar todos", AGAIN_E = "Press again to disconnect everyone Toque de novo para desconectar todos";
  const EXPLAIN = "Ends every Claude connection of this business, yours and everyone else's. Encerra todas as conexões do Claude desta empresa, as suas e as de todas as outras pessoas.";
  const ALL = "Disconnect all Desconectar tudo";
  const noSwitches = CONNECTED.switches;
  const TWO = Object.assign({}, CONNECTED, { connections: [
    { id: "aic_web", app: "claude", connected_at: "2026-12-07T15:00:00.000Z", approver_name: "Pat Owner", last_used_at: "", switches: noSwitches },
    { id: "aic_code", app: "code", connected_at: "2026-12-08T16:30:00.000Z", approver_name: "Pat Owner", last_used_at: "", switches: noSwitches }],
    others: [{ id: "aic_p", name: "Pat Partner", app: "claude", connected_at: "2026-12-08T16:30:00.000Z", switches: noSwitches }] });
  const count = (p, label) => p.buttons().filter((b) => b.textContent === label).length;
  // The owner, with their own two connections and one of a partner.
  const p = openAs("client", [[200, TWO], [200, { ok: true }], [200, NOT_CONNECTED]]);
  await p.mount();
  await p.settle();
  ok(count(p, EVERYONE) === 1 && p.text().indexOf(EXPLAIN) !== -1, "the owner sees ONE Disconnect everyone button, with the line that says what it ends", p.text().slice(-400));
  ok(count(p, ALL) === 1 && count(p, DISCONNECT) === 3, "and the person's own Disconnect all and each block's own Disconnect are still there (1 and 3)", [count(p, ALL), count(p, DISCONNECT)]);
  const order = p.buttons().map((b) => b.textContent);
  ok(order.indexOf(EVERYONE) > order.lastIndexOf(DISCONNECT) && order.indexOf(EVERYONE) > order.indexOf(ALL), "it comes after every other Disconnect of the card");
  p.click(EVERYONE);
  await p.settle();
  ok(p.sent.length === 1 && p.visibleButton(AGAIN_E) && p.visibleButton(CANCEL) && !p.visibleButton(EVERYONE), "the first press sends nothing: it shows Press again to disconnect everyone and Cancel");
  p.click(CANCEL);
  await p.settle();
  ok(p.sent.length === 1 && p.visibleButton(EVERYONE) && !p.visibleButton(AGAIN_E), "Cancel sends nothing and puts the button back");
  p.click(EVERYONE);
  const second = p.click(AGAIN_E);
  second.click();
  await p.settle();
  ok(p.sent.length === 3 && p.sent[1].path === "/api/clients/client-1/claude/connection?everyone=1" && p.sent[1].method === "DELETE" && p.sent[1].body === undefined && p.sent[2].method === "GET", "the second press sends DELETE .../claude/connection?everyone=1 ONCE (a third press while it is sent sends nothing), then the card is read again", p.sent.slice(1));
  ok(p.text().indexOf("Disconnected. Desconectado.") !== -1 && count(p, EVERYONE) === 0, "200: the card says Disconnected. and, with nothing connected, the button is gone");
  // A refused or failed press: the busy line, and the card stays.
  for (const answer of [[403, { error: "forbidden" }], [429, { error: "busy" }], "throw"]) {
    const q = openAs("client", [[200, TWO], answer]);
    await q.mount();
    await q.settle();
    q.click(EVERYONE);
    q.click(AGAIN_E);
    await q.settle();
    ok(q.sent.length === 2 && q.text().indexOf(BUSY) !== -1 && count(q, EVERYONE) === 1, "a disconnect everyone answered " + (answer === "throw" ? "by a failure" : answer[0]) + " shows the busy line and the card stays");
  }
  // The owner who is not connected, while a staff person is: the button is there.
  const staffOnly = openAs("client", [[200, Object.assign({}, NOT_CONNECTED, { others: TWO.others, log: [] })]]);
  await staffOnly.mount();
  await staffOnly.settle();
  ok(count(staffOnly, EVERYONE) === 1 && staffOnly.text().indexOf("Pat Partner") !== -1, "an owner with no connection of their own still gets it when somebody else of the business is connected");
  // The owner with one connection and nobody else's: it is still there (the same place every time).
  const single = openAs("client", [[200, CONNECTED]]);
  await single.mount();
  await single.settle();
  ok(count(single, EVERYONE) === 1 && count(single, DISCONNECT) === 1, "an owner with one connection sees it too");
  // Nothing connected in the business: no button.
  const none = openAs("client", [[200, NOT_CONNECTED]]);
  await none.mount();
  await none.settle();
  ok(none.buttons().length === 0, "with nothing connected in the business there is no button at all");
  // NOT the owner: a partner, staff, a salesperson, or a page that does not know the role.
  for (const role of ["partner", "staff_finance", "staff", "seller", "", undefined, "Client", "owner"]) {
    const x = openAs(role, [[200, TWO]]);
    await x.mount();
    await x.settle();
    ok(count(x, EVERYONE) === 0 && x.text().indexOf(EXPLAIN) === -1 && count(x, ALL) === 1 && count(x, DISCONNECT) === 3, "a person whose role on the page is " + JSON.stringify(role) + " never sees Disconnect everyone (their own Disconnects stay)");
  }
  ok((cardScript.match(/apiFetch\(/g) || []).length === 3 && (cardScript.match(/\?everyone=1/g) || []).length === 1 && /portalLoginRole === "client"/.test(cardScript), "the card still talks to the server in three places, names ?everyone=1 once, and shows the button for the owner's role only");
}

T.done();
