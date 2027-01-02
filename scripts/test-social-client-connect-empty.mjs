// The client Social page with NOTHING connected: the Connect buttons are right there in the page body (not only in the panel),
// the grid never stays on "Loading...", both languages. Staff mode is unchanged except one plain line on a not connected card.
// The real setting file (social-client-mode.js) and the real cardHtml of social.html run in a node vm with a fake page and a fake Worker.
//   node scripts/test-social-client-connect-empty.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { Node } from "./social-page-harness.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let fails = 0, passes = 0;
const t = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passes++; } else { fails++; }
    console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const flush = async () => { for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); } };

function page(lang, server, o) {
    const x = o || {};
    const doc = { listeners: {} };
    class N extends Node { replaceChildren() { this.textContent = ""; } }
    doc.body = new N("body", doc); doc.body.classList.add(lang === "pt" ? "lang-pt" : "lang-en");
    doc.documentElement = new N("html", doc);
    doc.createElement = (tag) => new N(tag, doc);
    doc.createTextNode = (text) => { const n = new N("#text", doc); n._text = String(text); return n; };
    const box = new N("div", doc); box.id = "socialConnect"; box.hidden = true; doc.body.appendChild(box);
    const grid = new N("div", doc); grid.id = "socialGrid"; doc.body.appendChild(grid);
    const loading = new N("div", doc); loading.classList.add("empty-state"); const ltxt = new N("span", doc); ltxt.textContent = "Loading..."; loading.appendChild(ltxt); grid.appendChild(loading);
    doc.getElementById = (id) => (id === "socialConnect" ? box : id === "socialGrid" ? grid : null);
    doc.addEventListener = (k, f) => { (doc.listeners[k] = doc.listeners[k] || []).push(f); };
    doc.dispatchEvent = (ev) => { (doc.listeners[ev.type] || []).forEach((f) => f(ev)); };
    const calls = [], top = { location: { href: "" } };
    const win = { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: "?portal=1&lang=" + lang + (x.search || ""), origin: "https://apex.resonateai.online" }, localStorage: { getItem: (k) => (k === "apex_client_token" ? "portal-session" : k === "apex_client_id" ? "biz-1" : k === "apex_social_which_biz-1" && x.which ? JSON.stringify(x.which) : null), setItem() {} }, addEventListener() {}, top, apexIsNative: x.native ? () => true : undefined };
    const fetch = async (url, init) => {
        const u = new URL(url); const call = { path: u.pathname.replace("/api/portal/social", ""), method: (init && init.method) || "GET" }; calls.push(call);
        const r = server(call) || { status: 404, body: {} };
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
    };
    class CustomEvent { constructor(type) { this.type = type; } }
    const ctx = vm.createContext({ window: win, document: doc, fetch, CustomEvent, Promise, JSON, String, Number, encodeURIComponent, RegExp, Error, Object, Array, Date, console: { log() {}, error() {} } });
    vm.runInContext(read("social-client-mode.js"), ctx);
    const buttons = () => grid.all().filter((n) => n.tagName === "BUTTON").map((n) => n.textContent);
    return { mode: win.SocialMode, grid, box, calls, top, buttons, boot: async () => { win.SocialMode.boot(); await flush(); }, click: async (label) => { const b = grid.all().find((n) => n.tagName === "BUTTON" && n.textContent === label); (b.listeners.click || []).forEach((f) => f({})); await flush(); } };
}
const META = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, accounts: [], features: [] }, o || {}) });
const YT = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, channel: null, features: [] }, o || {}) });
const serverOf = (meta, yt, more) => (c) => (more && more(c)) || (c.path === "/connect/state" ? meta : c.path === "/youtube/state" ? yt : null);

// ---- client mode, nothing connected ----
for (const [lang, want] of [["en", { title: "Nothing is connected yet.", a: "Connect Facebook and Instagram", b: "Connect YouTube", line: "Connect an account to see your numbers here.", note: "Apex only reads and posts on YOUR accounts." }], ["pt", { title: "Nada conectado ainda.", a: "Conectar Facebook e Instagram", b: "Conectar o YouTube", line: "Conecte uma conta para ver os seus números aqui.", note: "O Apex só lê e publica nas SUAS contas." }]]) {
    const p = page(lang, serverOf(META(), YT(), (c) => (c.path === "/connect/start" ? { status: 200, body: { url: "https://www.facebook.com/dialog/oauth?x=1" } } : null)), { which: { fb: true, ig: true, yt: true } });
    t(lang + ": before the state is read the grid still holds its first line (nothing invented)", /Loading/.test(p.grid.textContent), true);
    await p.boot();
    const words = p.grid.textContent;
    t(lang + ": with available:true and connected:false the page body has the line, the note and BOTH Connect buttons", [words.includes(want.title), words.includes(want.line), words.includes(want.note), p.buttons().filter((b) => b === want.a || b === want.b)], [true, true, true, [want.a, want.b]]);
    const blank = page(lang, serverOf(META(), YT())); await blank.boot();
    t(lang + ": nothing checked (no saved answer): the line and the note, and NO Connect button until the person checks what they have", [blank.grid.textContent.includes(want.title), blank.grid.textContent.includes(want.line), blank.grid.textContent.includes(lang === "en" ? "Check the ones you have." : "Marque as que você tem."), blank.buttons()], [true, true, true, []]);
    t(lang + ": the grid no longer says Loading or Carregando", /Loading|Carregando/.test(words), false);
    t(lang + ": the panel above is empty with nothing connected, so it is hidden (changed 2027-01-01: no blank block; the form is in the grid's own card)", [p.box.hidden, p.box.textContent.includes(want.a)], [true, false]);   // the question and the buttons are drawn ONCE: in the grid's own card
    t(lang + ": ONE YouTube Connect path: the panel above the check boxes has no Connect YouTube block, the grid has the one button", [p.box.textContent.includes(want.b), p.box.all().filter((n) => n.tagName === "BUTTON").length, p.grid.all().filter((n) => n.tagName === "BUTTON" && n.textContent === want.b).length], [false, 0, 1]);
    t(lang + ": the permission wording is kept, folded under the one button", [p.grid.textContent.includes(lang === "en" ? "What Apex asks for" : "O que o Apex pede"), p.grid.textContent.includes(lang === "en" ? "Apex never changes or deletes anything else on your channel." : "O Apex nunca muda nem apaga mais nada no seu canal.")], [true, true]);
    await p.click(want.a);
    t(lang + ": the grid's Facebook button starts the same connect and sends the whole window to Facebook", [p.calls.filter((c) => c.path === "/connect/start").length, p.top.location.href], [1, "https://www.facebook.com/dialog/oauth?x=1"]);
}
{   // the YouTube button
    const p = page("en", serverOf(META(), YT(), (c) => (c.path === "/youtube/start" ? { status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } } : null)), { which: { yt: true } });
    await p.boot(); await p.click("Connect YouTube");
    t("the grid's Connect YouTube button starts the YouTube connect and sends the whole window to Google", [p.calls.filter((c) => c.path === "/youtube/start").length, p.top.location.href], [1, "https://accounts.google.com/o/oauth2/v2/auth?x=1"]);
}
{   // only one is available
    const p = page("en", serverOf(META({ available: false }), YT()), { which: { yt: true } });
    await p.boot();
    t("Facebook not available yet: only the YouTube button is drawn, no Loading", [p.buttons(), /Loading/.test(p.grid.textContent)], [["Connect YouTube"], false]);
    const q = page("en", serverOf(META({ available: false }), YT({ available: false })));
    await q.boot();
    t("nothing available: one plain Not available yet line, no button, no Loading", [q.grid.textContent, q.buttons()], ["Not available yet.", []]);
    const r = page("en", serverOf({ status: 403, body: {} }, { status: 403, body: {} }));
    await r.boot();
    t("both refused (403): the same plain line, no Loading", [r.grid.textContent, r.buttons()], ["Not available yet.", []]);
    const n = page("en", serverOf(META(), YT()), { native: true, which: { fb: true, ig: true, yt: true } });
    await n.boot();
    t("inside the app the YouTube button is not drawn; the line says to open a browser", [n.buttons().filter((b) => /^Connect /.test(b)), /open Apex in a web browser/.test(n.grid.textContent)], [["Connect Facebook and Instagram"], true]);
}
{   // something connected: the grid is left to the numbers screen
    const p = page("en", serverOf(META({ connected: true, accounts: [{ network: "facebook", name: "P", health: "ok", webhook_subscribed: true }] }), YT()));
    await p.boot();
    t("with Facebook connected the grid is not touched by the setting file (the numbers screen draws it)", [p.grid.textContent, p.buttons()], ["Loading...", []]);
}

// ---- every failure says which call, its status and what it returned (rule 15) ----
{
    const p = page("en", serverOf(META(), YT()), { search: "&social_connect=failed-token-100", which: { fb: true } });
    await p.boot();
    t("back from Facebook with a refused code exchange: the panel names the step and the Meta code", [/Facebook did not complete the connection/.test(p.box.textContent), /Step that failed: the code exchange with Facebook\. Error code: 100\./.test(p.box.textContent)], [true, true]);
    const q = page("pt", serverOf(META(), YT()), { search: "&social_connect=failed-me-190", which: { fb: true } });
    await q.boot();
    t("the same in Portuguese, with the code", /Etapa que falhou: a leitura de quem conectou \(\/me\)\. Código de erro: 190\./.test(q.box.textContent), true);
    const i = page("en", serverOf(META(), YT()), { search: "&social_connect=failed-internal", which: { fb: true } });
    await i.boot();
    t("an internal error after Facebook returned is named as such", /Step that failed: an internal Apex error after Facebook returned\./.test(i.box.textContent), true);
    const PID = "11111111-2222-3333-4444-555555555555";
    const e = page("en", serverOf(META(), YT(), (c) => (c.path === "/connect/pages" ? { status: 200, body: { pages: [], detail_en: "Calls to Facebook: me/accounts returned 0, me/businesses returned 1. Permissions granted: pages_show_list. Businesses selected: 1802050244472476. Pages selected: 1562930483567031.", detail_pt: "x" } } : null)), { search: "&social_connect=" + PID, which: { fb: true } });
    await e.boot();
    t("an empty Page list is never silent: it shows the calls made, the count each returned, the permission names and the selected ids", [/Facebook listed no Page that you manage/.test(e.box.textContent), /me\/accounts returned 0, me\/businesses returned 1/.test(e.box.textContent), /Businesses selected: 1802050244472476/.test(e.box.textContent)], [true, true, true]);
    const f = page("en", serverOf(META(), YT(), (c) => (c.path === "/connect/pages" ? { status: 500, body: {} } : null)), { search: "&social_connect=" + PID, which: { fb: true } });
    await f.boot();
    t("a Worker failure on the Pages call shows the call and the HTTP status", /\[\/connect\/pages: HTTP 500\]/.test(f.box.textContent), true);
}

// ---- staff mode: the setting file does nothing, and a not connected card gets one plain line ----
{
    const doc = { createElement() { throw new Error("staff must draw nothing"); } };
    const ctx = vm.createContext({ window: { location: { search: "" } }, document: doc });
    vm.runInContext(read("social-client-mode.js"), ctx);
    t("staff mode: the setting file is staff, no client drawing", [ctx.window.SocialMode.client, ctx.window.SocialMode.staff, typeof ctx.window.SocialMode.draw], [false, true, "undefined"]);
}
{
    const src = read("social.html");
    const fn = (name) => { const a = src.indexOf("    function " + name + "("); let depth = 0, i = src.indexOf("{", a); for (; i < src.length; i++) { if (src[i] === "{") { depth++; } else if (src[i] === "}") { depth--; if (!depth) { break; } } } return src.slice(a, i + 1); };
    const run = (client, lang, c) => {
        const ctx = vm.createContext({ CLIENT_MODE: client, state: { notes: {}, busy: {}, form: null }, t: (pt, en) => (lang === "pt" ? pt : en), pair: (x) => x[1], NETWORK_NAMES: { facebook: ["Facebook", "Facebook"], youtube: ["YouTube", "YouTube"] }, STATE_NAMES: { not_connected: ["Não conectado", "Not connected"], connected: ["", ""] }, ICONS: { not_connected: "", connected: "" }, escHtml: (x) => String(x), stateLines: () => [], numbersHtml: () => "", confirmHtml: () => "", heldHtml: () => "", failureHtml: () => "", missingHtml: () => "", goalHtml: () => "", formHtml: () => "", refreshLabel: () => "", youtubeHtml: () => "", ytPeriodHtml: () => "", notesHtml: () => "", postsHtml: () => "" });
        vm.runInContext(fn("cardHtml"), ctx);
        return ctx.cardHtml(c);
    };
    const fb = { id: "apex-facebook-en", network: "facebook", language: "en", name: "Apex", state: "not_connected", can_refresh: false };
    const en = run(false, "en", fb), pt = run(false, "pt", fb);
    t("staff: a not connected Facebook card says where a client connects, in English and in Portuguese, and has no new button (only the two it already had: refresh and add by hand)", [/Not connected\. A client connects their own account in the client portal, on the Social numbers tab\./.test(en), /na aba Números sociais/.test(pt), (en.match(/<button/g) || []).length], [true, true, 2]);
    t("staff: a connected card and a YouTube card get no such line; client mode never gets it", [/data-connect-hint/.test(run(false, "en", Object.assign({}, fb, { state: "connected" }))), /data-connect-hint/.test(run(false, "en", Object.assign({}, fb, { network: "youtube" }))), /data-connect-hint/.test(run(true, "en", fb))], [false, false, false]);
}
t("no browser pop-up and no innerHTML in the new code", [/\b(confirm|alert|prompt)\(/.test(read("social-client-mode.js")), /innerHTML/.test(read("social-client-mode.js"))], [false, false]);
console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
