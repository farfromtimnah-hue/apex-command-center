// The client Social numbers page shows Connect material ONLY for what is not connected (2027-01-01).
// States: nothing connected, only Facebook and Instagram, only YouTube, all three, partly failed (a broken connection, a refused state,
// a network that is not available yet). Both languages. The real setting file runs in a node vm with a fake page and a fake Worker.
//   node scripts/test-social-connect-only-what-is-missing.mjs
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

// a page like social.html: the panel is above the numbers in the file; the setting file moves it below when something is connected
function page(lang, server, o) {
    const x = o || {};
    const doc = { listeners: {} };
    class N extends Node {
        replaceChildren() { this.textContent = ""; }
        get nextElementSibling() { if (!this.parent) { return null; } const k = this.parent.children; return k[k.indexOf(this) + 1] || null; }
        get nextSibling() { return this.nextElementSibling; }
        get parentNode() { return this.parent; }
    }
    doc.body = new N("body", doc); doc.body.classList.add(lang === "pt" ? "lang-pt" : "lang-en");
    doc.documentElement = new N("html", doc);
    doc.createElement = (tag) => new N(tag, doc);
    doc.createTextNode = (text) => { const n = new N("#text", doc); n._text = String(text); return n; };
    const box = new N("div", doc); box.id = "socialConnect"; box.hidden = true; doc.body.appendChild(box);
    const grid = new N("div", doc); grid.id = "socialGrid"; doc.body.appendChild(grid);
    doc.getElementById = (id) => (id === "socialConnect" ? box : id === "socialGrid" ? grid : null);
    doc.addEventListener = (k, f) => { (doc.listeners[k] = doc.listeners[k] || []).push(f); };
    doc.dispatchEvent = (ev) => { (doc.listeners[ev.type] || []).forEach((f) => f(ev)); };
    const calls = [], top = { location: { href: "" } }, errors = [];
    const win = { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: "?portal=1&lang=" + lang + (x.search || ""), origin: "https://apex.resonateai.online" }, localStorage: { getItem: (k) => (k === "apex_client_token" ? "portal-session" : k === "apex_client_id" ? "biz-1" : k === "apex_social_which_biz-1" && x.which ? JSON.stringify(x.which) : null), setItem() {} }, addEventListener() {}, top, apexIsNative: x.native ? () => true : undefined, console: { error: (m) => errors.push(m) } };
    const fetch = async (url, init) => {
        const u = new URL(url); const call = { path: u.pathname.replace("/api/portal/social", ""), method: (init && init.method) || "GET" }; calls.push(call);
        const r = server(call) || { status: 404, body: {} };
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
    };
    class CustomEvent { constructor(type) { this.type = type; } }
    const ctx = vm.createContext({ window: win, document: doc, fetch, CustomEvent, Promise, JSON, String, Number, encodeURIComponent, RegExp, Error, Object, Array, Date, console: { log() {}, error() {} } });
    vm.runInContext(read("social-client-mode.js"), ctx);
    const everything = () => box.all().concat(grid.all());
    const buttons = () => everything().filter((n) => n.tagName === "BUTTON").map((n) => n.textContent);
    return {
        mode: win.SocialMode, box, grid, doc, calls, errors, top, buttons, everything,
        boxText: () => box.textContent, gridText: () => grid.textContent,
        // The Ads tick box (added 2027-01-02, proved in scripts/test-social-ads-boost.mjs) is not one of the "which social media" rows.
        checks: () => everything().filter((n) => n.tagName === "LABEL" && !(n.children[0] && n.children[0].getAttribute && n.children[0].getAttribute("data-which") === "ads")).map((n) => n.children[1].textContent),
        inputs: () => everything().filter((n) => n.tagName === "INPUT" && n.getAttribute("data-which") !== "ads"),
        links: () => box.all().filter((n) => n.tagName === "A").map((a) => a.attrs.href),
        order: () => doc.body.children.map((c) => c.id),
        tick: async (label) => { const r = everything().find((n) => n.tagName === "LABEL" && n.children[1] && n.children[1].textContent === label); const cb = r.children[0]; cb.checked = !cb.checked; (cb.listeners.change || []).forEach((f) => f({})); await flush(); },
        boot: async () => { win.SocialMode.boot(); await flush(); },
        click: async (label) => { const b = everything().find((n) => n.tagName === "BUTTON" && n.textContent === label); (b.listeners.click || []).forEach((f) => f({})); await flush(); }
    };
}
const META = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, accounts: [], features: [], instagram_login_available: true }, o || {}) });
const META_ON = (o) => META(Object.assign({ connected: true, accounts: [{ network: "facebook", name: "Apex Business System", health: "ok", webhook_subscribed: true }, { network: "instagram", handle: "apexbusinesssystem", name: "x", health: "ok", webhook_subscribed: true }] }, o || {}));
const YT = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, channel: null, features: [] }, o || {}) });
const YT_ON = (o) => YT(Object.assign({ connected: true, channel: { name: "Chan", handle: "chan", health: "ok" }, posting_enabled: true, features: [{ pt: "Números", en: "Numbers", on: true }] }, o || {}));
const serverOf = (meta, yt, more) => (c) => (more && more(c)) || (c.path === "/connect/state" ? meta : c.path === "/youtube/state" ? yt : c.path === "/connect/start" ? { status: 200, body: { url: "https://www.facebook.com/dialog/oauth?x=1" } } : c.path === "/youtube/start" ? { status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } } : null);

const W = {
    en: { q: "Which social media do you have?", fb: "Facebook Page", ig: "Instagram", yt: "YouTube", cFB: "Connect Facebook and Instagram", cYT: "Connect YouTube", disc: "Disconnect", discYT: "Disconnect YouTube", check: "Check the ones you have.", nothing: "Nothing is connected yet.", privacy: "Apex privacy", notYet: "Not available yet.", promise: "Apex only reads and posts on YOUR accounts.", stale: "connection panel above", fbLine: "Facebook: Apex Business System - connected", igLine: "Instagram: @apexbusinesssystem - connected", ytLine: "YouTube: Chan (@chan) - connected", bigHeadMeta: "Facebook and Instagram connection", bigHeadYT: "YouTube connection", reconnect: "Reconnect" },
    pt: { q: "Quais redes sociais você tem?", fb: "Página do Facebook", ig: "Instagram", yt: "YouTube", cFB: "Conectar Facebook e Instagram", cYT: "Conectar o YouTube", disc: "Desconectar", discYT: "Desconectar o YouTube", check: "Marque as que você tem.", nothing: "Nada conectado ainda.", privacy: "Privacidade do Apex", notYet: "Ainda não disponível.", promise: "O Apex só lê e publica nas SUAS contas.", stale: "painel de conexão acima", fbLine: "Facebook: Apex Business System - conectado", igLine: "Instagram: @apexbusinesssystem - conectado", ytLine: "YouTube: Chan (@chan) - conectado", bigHeadMeta: "Conexão com o Facebook e o Instagram", bigHeadYT: "Conexão com o YouTube", reconnect: "Conectar de novo" }
};

for (const lang of ["en", "pt"]) {
    const w = W[lang];
    // ---- 1. nothing connected: exactly today's behaviour ----
    {
        const p = page(lang, serverOf(META(), YT()), { which: { fb: true, ig: true, yt: true } });
        await p.boot();
        t(lang + " nothing connected: the numbers screen's own card has the question, all three check rows, both Connect buttons, and the words Nothing is connected yet", [p.checks(), p.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), p.gridText().includes(w.q), p.gridText().includes(w.nothing), p.gridText().includes(w.promise)], [[w.fb, w.ig, w.yt], [w.cFB, w.cYT], true, true, true]);
        t(lang + " nothing connected: the panel is empty and hidden, and stays above the numbers", [p.box.hidden, p.box.children.length, p.order()], [true, 0, ["socialConnect", "socialGrid"]]);
        const blank = page(lang, serverOf(META(), YT())); await blank.boot();
        t(lang + " nothing connected and nothing checked: no Connect button until something is checked", [blank.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), blank.gridText().includes(w.check)], [[], true]);
    }
    // ---- 2. only Facebook and Instagram connected ----
    {
        const p = page(lang, serverOf(META_ON(), YT()));
        await p.boot();
        t(lang + " Facebook and Instagram connected: one compact line per account and one Disconnect; no big heading; the only extra words are ONE short privacy line with links", [p.boxText().includes(w.fbLine), p.boxText().includes(w.igLine), p.buttons().filter((b) => b === w.disc).length, p.boxText().includes(w.bigHeadMeta), p.box.all().filter((n) => n.getAttribute && n.getAttribute("data-privacy-line")).length], [true, true, 1, false, 1]);
        t(lang + " Facebook and Instagram connected: the check box screen offers only YouTube, unticked; there is no Facebook or Instagram row and no Connected row", [p.checks(), p.inputs().map((n) => n.checked), p.boxText().includes(w.q)], [[w.yt], [false], true]);
        t(lang + " Facebook and Instagram connected: no Connect button until YouTube is ticked", [p.buttons().filter((b) => /^(Connect|Conectar) /.test(b))], [[]]);
        t(lang + " Facebook and Instagram connected: the numbers come first, the panel sits below them", [p.order()], [["socialGrid", "socialConnect"]]);
        t(lang + " Facebook and Instagram connected: nothing about YouTube is drawn except its check row (no stale line pointing at a panel)", [p.boxText().includes(w.stale), p.gridText().includes(w.stale), p.boxText().includes(w.bigHeadYT)], [false, false, false]);
        await p.tick(w.yt);
        t(lang + " ticking YouTube gives the one Connect YouTube button, with the permission wording folded, and still no Facebook or Instagram button", [p.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), p.boxText().includes(lang === "en" ? "What Apex asks for" : "O que o Apex pede")], [[w.cYT], true]);
        await p.click(w.cYT);
        t(lang + " Connect YouTube still sends the whole window to Google", [p.calls.filter((c) => c.path === "/youtube/start").length, p.top.location.href], [1, "https://accounts.google.com/o/oauth2/v2/auth?x=1"]);
    }
    // ---- 3. only YouTube connected ----
    {
        const p = page(lang, serverOf(META(), YT_ON()), { which: { fb: true } });
        await p.boot();
        t(lang + " only YouTube connected: the compact YouTube line with its Disconnect, no big heading, no posting paragraph", [p.boxText().includes(w.ytLine), p.buttons().filter((b) => b === w.discYT).length, p.boxText().includes(w.bigHeadYT), /Posting is on|A postagem está ligada/.test(p.boxText())], [true, 1, false, false]);
        t(lang + " only YouTube connected: the check boxes offer only the Facebook Page and Instagram rows; YouTube is not offered again", [p.checks(), p.buttons().filter((b) => /^(Connect|Conectar) /.test(b))], [[w.fb, w.ig], [lang === "en" ? "Connect Facebook" : "Conectar o Facebook"]]);
        t(lang + " only YouTube connected: the numbers come first and the YouTube links line is one short line", [p.order(), p.links().includes("https://www.youtube.com/t/terms"), p.links().includes("privacy.html")], [["socialGrid", "socialConnect"], true, true]);
    }
    // ---- 4. all three connected ----
    {
        const p = page(lang, serverOf(META_ON(), YT_ON()));
        await p.boot();
        t(lang + " all three connected: no check box, no question, no Connect button at all", [p.inputs().length, p.boxText().includes(w.q), p.buttons().filter((b) => /^(Connect|Conectar) /.test(b)).length], [0, false, 0]);
        t(lang + " all three connected: only the compact lines, their Disconnect buttons and ONE short links line (privacy link reachable)", [p.boxText().includes(w.fbLine), p.boxText().includes(w.ytLine), p.buttons(), p.links().includes("privacy.html"), p.boxText().includes(w.promise), p.box.all().filter((n) => n.getAttribute && n.getAttribute("data-privacy-line")).length], [true, true, [w.disc, w.discYT], true, false, 1]);
        t(lang + " all three connected: the numbers are the first thing", [p.order()], [["socialGrid", "socialConnect"]]);
    }
    // ---- 5. partly failed ----
    {
        // a broken Facebook connection (Meta asks to connect again) while YouTube is not connected
        const p = page(lang, serverOf(META_ON({ accounts: [{ network: "facebook", name: "Apex Business System", health: "needs_reconnect", webhook_subscribed: true }] }), YT()));
        await p.boot();
        t(lang + " a broken connection keeps its plain words, a Reconnect button and Disconnect", [/Facebook asks you to connect again|O Facebook pede que você conecte de novo/.test(p.boxText()), p.buttons().includes(w.reconnect), p.buttons().includes(w.disc)], [true, true, true]);
        // the Worker refused the YouTube state (500) while Facebook is connected: nothing invented, nothing pointing at a missing panel
        const q = page(lang, serverOf(META_ON(), { status: 500, body: {} }));
        await q.boot();
        t(lang + " the YouTube answer failed (500) while Facebook is connected: no row, no Connect button, Facebook still shown, and ONE line names the call, the status and the count, also in the log (rule 15)", [q.checks(), q.boxText().includes(w.fbLine), q.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), q.boxText().includes("[GET /youtube/state: HTTP 500, 0 "), q.errors.some((e) => e === "[social connect] GET /youtube/state failed: HTTP 500, 0 items returned")], [[], true, [], true, true]);
        const q403 = page(lang, serverOf(META_ON(), { status: 403, body: {} }));
        await q403.boot();
        t(lang + " YouTube refused with 403 (not available for this account) while Facebook is connected: that is not a failure, nothing about YouTube is drawn", [q403.boxText().includes("/youtube/state"), q403.errors.length], [false, 0]);
        // YouTube not available yet while only YouTube... Facebook not connected and available
        const r = page(lang, serverOf(META(), YT({ available: false })), { which: { fb: true } });
        await r.boot();
        t(lang + " YouTube not available yet and nothing connected: no YouTube row problem; the Facebook button works and nothing says YouTube is available", [r.buttons().filter((b) => /^(Connect|Conectar) /.test(b)), r.gridText().includes(w.bigHeadYT)], [[lang === "en" ? "Connect Facebook" : "Conectar o Facebook"], false]);
        // coming back from Facebook with a failure while YouTube is connected: the news stays ABOVE the numbers
        const f = page(lang, serverOf(META(), YT_ON()), { search: "&social_connect=failed-token-100", which: { fb: true } });
        await f.boot();
        t(lang + " a failed return from Facebook while YouTube is connected: the message names the step and code and the panel sits ABOVE the numbers so it is seen", [/code exchange with Facebook\. Error code: 100\.|troca do código com o Facebook\. Código de erro: 100\./.test(f.boxText()), f.order()], [true, ["socialConnect", "socialGrid"]]);
        // nothing available anywhere while something is connected elsewhere is not a case; nothing available and nothing connected:
        const n = page(lang, serverOf(META({ available: false }), YT({ available: false })));
        await n.boot();
        t(lang + " nothing available and nothing connected: the one plain Not available yet line", [n.gridText(), n.buttons()], [w.notYet, []]);
    }
    // ---- 6. disconnect puts the connect material back ----
    {
        let on = true;
        const p = page(lang, (c) => (c.path === "/connect/disconnect" ? (on = false, { status: 200, body: { disconnected: true, note_en: "Done.", note_pt: "Feito." } }) : c.path === "/connect/state" ? (on ? META_ON() : META()) : c.path === "/youtube/state" ? YT() : null));
        await p.boot();
        await p.click(w.disc);
        await p.click(lang === "en" ? "Yes, disconnect and delete" : "Sim, desconectar e apagar");
        t(lang + " after Disconnect of the last network: the check boxes and the message come back, numbers screen card shows Nothing is connected yet", [p.calls.filter((c) => c.path === "/connect/disconnect").length, p.gridText().includes(w.q), p.gridText().includes(w.nothing), p.order()], [1, true, true, ["socialConnect", "socialGrid"]]);
    }
}

// ---- rule 15: a failure to move the panel is said, in the log and on the mode, and the panel stays shown ----
{
    const p = page("en", serverOf(META_ON(), YT()));
    p.grid.parent.insertBefore = () => { throw new Error("no such node"); };
    await p.boot();
    t("moving the panel fails once: the reason names the move and the error, it is in the log, and the panel is still drawn", [/^moving the connect panel below the numbers failed: no such node$/.test(p.mode.placeError || ""), p.errors.length > 0 && /\[social connect\] moving the connect panel below the numbers failed: no such node/.test(p.errors[0]), p.box.hidden, p.boxText().includes("Facebook: Apex Business System - connected"), p.boxText().includes("[moving the connect panel below the numbers failed: no such node]")], [true, true, false, true, true]);
}
// ---- the page file: no stale line, no long paragraph ----
{
    const src = read("social-client-mode.js"), html = read("social.html");
    t("the stale YouTube line and its function are gone from the numbers page (English and Portuguese)", [/connection panel above/.test(html), /painel de conexão acima/.test(html), /clientYoutubeNoteHtml/.test(html)], [false, false, false]);
    t("the long YouTube paragraph is not in the setting file any more (the folded permission wording is)", [/Not connected\. Connect your business's YouTube channel/.test(src), /What Apex asks for/.test(src)], [false, true]);
    t("no browser pop-up and no innerHTML in the setting file", [/\b(confirm|alert|prompt)\(/.test(src), /innerHTML/.test(src)], [false, false]);
}
console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
