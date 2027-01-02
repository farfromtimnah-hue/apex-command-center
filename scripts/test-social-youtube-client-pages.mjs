// The client's YouTube on the portal screens: the YouTube section of the ONE Connect panel (social-client-mode.js),
// the numbers screen (social.html) and the post calendar (social-calendar.html) in CLIENT mode.
// The real page scripts run in a node vm against a tiny fake page and a fake Worker. Made up data only.
//   node scripts/test-social-youtube-client-pages.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { Node, makeHarness, fakeWorker, ACCOUNTS } from "./social-page-harness.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let fails = 0, passes = 0;
const t = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passes++; } else { fails++; }
    console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const PENDING = "11111111-2222-4333-8444-555555555555";
const EVIL = "<img src=x onerror=alert(1)> Client Channel";
const flush = async () => { for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); } };

// ---- the Connect panel, run as a client inside the portal frame ---------------------------------------------------------
function panel(search, server, o) {
    const x = o || {};
    const doc = { byId: {}, listeners: {} };
    class N extends Node { replaceChildren() { this.textContent = ""; } }
    doc.body = new N("body", doc); doc.body.classList.add(x.lang === "pt" ? "lang-pt" : "lang-en");
    doc.documentElement = new N("html", doc);
    doc.createElement = (tag) => new N(tag, doc);
    doc.createTextNode = (text) => { const n = new N("#text", doc); n._text = String(text); return n; };
    const box = new N("div", doc); box.id = "socialConnect"; box.hidden = true; doc.body.appendChild(box);
    doc.getElementById = (id) => (id === "socialConnect" ? box : null);
    doc.addEventListener = (k, f) => { (doc.listeners[k] = doc.listeners[k] || []).push(f); };
    const events = [];
    doc.dispatchEvent = (ev) => { events.push(ev.type); (doc.listeners[ev.type] || []).forEach((f) => f(ev)); };
    const calls = [];
    const top = { location: { href: "" } };
    const kept = x.session || {};                      // the tab's sessionStorage: shared by a panel and the panel after a reload
    const clock = x.clock || { ms: 1000000 };
    const sessionStorage = { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = String(v); }, removeItem: (k) => { delete kept[k]; } };
    const win = { sessionStorage, location: { search, origin: "https://apex.resonateai.online" }, localStorage: { getItem: (k) => (k === "apex_client_token" ? "portal-session" : k === "apex_client_id" ? "biz-1" : k === "apex_social_which_biz-1" ? JSON.stringify(x.which || { yt: true }) : null), setItem() {} }, addEventListener() {}, top, apexIsNative: x.native ? () => true : undefined };
    const fetch = async (url, init) => {
        const u = new URL(url);
        const call = { path: u.pathname.replace("/api/portal/social", ""), query: u.search, method: (init && init.method) || "GET", body: init && init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization };
        calls.push(call);
        const r = server(call) || { status: 404, body: {} };
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
    };
    class CustomEvent { constructor(type) { this.type = type; } }
    const ctx = vm.createContext({ window: win, document: doc, fetch, CustomEvent, Promise, JSON, String, Number, encodeURIComponent, RegExp, Error, Object, Array, Date: { now: () => clock.ms }, console: { log() {}, error() {} } });
    vm.runInContext(read("social-client-mode.js"), ctx);
    const text = () => box.textContent;
    const buttons = () => box.all().filter((n) => n.tagName === "BUTTON");
    const click = async (label) => { const b = buttons().find((n) => n.textContent === label); if (!b) { throw new Error("no button: " + label + " in [" + buttons().map((n) => n.textContent).join(" | ") + "]"); } if (b.disabled) { throw new Error("disabled: " + label); } (b.listeners.click || []).forEach((f) => f({})); await flush(); };
    return { mode: win.SocialMode, box, calls, top, text, buttons, click, events, doc, kept, clock, boot: async () => { win.SocialMode.boot(); await flush(); } };
}
const META_OFF = { status: 200, body: { available: true, connected: false, accounts: [], granted: [], features: [] } };
const META_ON = { status: 200, body: { available: true, connected: true, accounts: [{ network: "facebook", name: "Client Page", health: "ok", webhook_subscribed: true }], granted: [], features: [] } };
const FEATURES = [{ key: "numbers", en: "Channel numbers and videos", pt: "Números e vídeos do canal", on: true }, { key: "analytics", en: "Channel analytics", pt: "Análises do canal", on: true }, { key: "scheduling", en: "Scheduled video uploads", pt: "Envio de vídeos agendados", on: true }];
const YT_OFF = { status: 200, body: { available: true, connected: false, channel: null, posting_enabled: false, features: [] } };
const ytOn = (health) => ({ status: 200, body: { available: true, connected: true, channel: { id: "test-client-temp-001-youtube", name: EVIL, handle: "client.chan", language: "en", health: health || "ok" }, posting_enabled: true, features: FEATURES.map((f) => Object.assign({}, f, { on: (health || "ok") === "ok" })) } });
const serverOf = (meta, yt, more) => (call) => {
    if (more) { const r = more(call); if (r) { return r; } }
    if (call.path === "/connect/state") { return meta; }
    if (call.path === "/youtube/state") { return typeof yt === "function" ? yt() : yt; }
    return null;
};
const ytCard = (p) => p.box.all().find((n) => n.classList.contains("sc-youtube"));

// 1. not connected
{
    const p = panel("?portal=1&lang=en", serverOf(META_OFF, YT_OFF, (c) => (c.path === "/youtube/start" ? { status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y" } } : null)));
    await p.boot();
    const card = ytCard(p), words = card.textContent;
    t("not connected: ONE panel holds both sections (Facebook and Instagram, then YouTube)", [p.box.children.length, p.box.children[0].children.map((c) => c.children[0].textContent), p.box.hidden], [1, ["Connect your social media", "YouTube connection"], false]);
    t("not connected (changed 2027-01-01: the long Not connected paragraph is gone, the same permission wording is folded under one short line): the three permissions in plain lines, and that nothing else on the channel is changed or deleted", [/Not connected\./.test(words), card.all().filter((n) => n.tagName === "LI").map((n) => n.textContent.split(":")[0]), /Apex never changes or deletes anything else on your channel\./.test(words), /You can disconnect whenever you want/.test(words)], [false, ["See your channel and videos", "See your channel's reports", "Upload the videos you schedule"], true, true]);
    t("not connected: the links YouTube's terms ask for are on screen (YouTube Terms of Service, Google privacy, Apex privacy, remove access at Google)", card.all().filter((n) => n.tagName === "A").map((a) => [a.textContent, a.attrs.href, a.attrs.rel]), [["YouTube Terms of Service", "https://www.youtube.com/t/terms", "noopener noreferrer"], ["Apex privacy", "privacy.html", "noopener noreferrer"], ["Google privacy", "https://policies.google.com/privacy", "noopener noreferrer"], ["Remove access at Google", "https://security.google.com/settings/security/permissions", "noopener noreferrer"]]);
    t("the two connection flags: nothing connected, and the screens are told once", [p.mode.connected, p.mode.youtubeConnected, p.mode.anyConnected, p.events.filter((e) => e === "apex:socialstate").length], [false, false, false, 1]);
    await p.click("Connect YouTube");
    const start = p.calls.find((c) => c.path === "/youtube/start");
    t("Connect YouTube asks the Worker for the Google address (signed in, nothing in the address) and sends the WHOLE window there", [start.method, start.body, start.query, start.auth, p.top.location.href], ["POST", {}, "", "Bearer portal-session", "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=y"]);
    const bad = panel("?portal=1&lang=en", serverOf(META_OFF, YT_OFF, (c) => (c.path === "/youtube/start" ? { status: 200, body: { url: "https://evil.example/accounts.google.com/" } } : null)));
    await bad.boot(); await bad.click("Connect YouTube");
    t("an address that is not Google's own is refused: the window goes nowhere and the panel says it did not work", [bad.top.location.href, /That did not work\. Please try again\./.test(ytCard(bad).textContent)], ["", true]);
    const app = panel("?portal=1&lang=en", serverOf(META_OFF, YT_OFF), { native: true });
    await app.boot();
    t("inside the phone app there is no Connect button (Google does not allow signing in there): the panel says to open Apex in a browser", [app.buttons().some((b) => b.textContent === "Connect YouTube"), /open Apex in a web browser/.test(ytCard(app).textContent)], [false, true]);
    const soon = panel("?portal=1&lang=en", serverOf(META_OFF, { status: 200, body: { available: false, connected: false, channel: null, features: [] } }));
    await soon.boot();
    t("when the Worker says not available, the section says Not available yet and offers no button", [ytCard(soon).textContent, soon.buttons().filter((b) => /YouTube/.test(b.textContent)).length], ["YouTube connectionNot available yet.", 0]);
}
// 2. back from Google: the confirmation step
{
    const picks = [];
    let connected = false;
    const p = panel("?portal=1&lang=en&social_youtube=" + PENDING, serverOf(META_OFF, () => (connected ? ytOn() : YT_OFF), (c) => {
        if (c.path === "/youtube/channels") { return { status: 200, body: { channels: [{ key: "a".repeat(24), title: EVIL, handle: "client.chan" }] } }; }
        if (c.path === "/youtube/pick") { picks.push(c.body); connected = !c.body.cancel; return { status: 200, body: c.body.cancel ? { canceled: true, revoked: true } : { connected: true, channel: EVIL, posting_enabled: true } }; }
        return null;
    }));
    await p.boot();
    const ch = p.calls.find((c) => c.path === "/youtube/channels");
    const name = ytCard(p).all().find((n) => n.classList.contains("sc-channel-name"));
    t("back from Google: the panel asks the Worker for the channel with the opaque pending id only, and shows the confirmation step", [ch.method, ch.query, /Is this the channel you want to connect to Apex\?/.test(ytCard(p).textContent), p.buttons().map((b) => b.textContent).filter((x) => /channel|Cancel/.test(x))], ["GET", "?pending=" + PENDING, true, ["Confirm this channel", "Cancel"]]);
    t("the channel name from Google is written as TEXT only: markup in it stays literal and makes no element", [name.textContent, name.children.length, name.children[0].tagName, ytCard(p).all().filter((n) => n.tagName === "IMG").length], [EVIL + " (@client.chan)", 1, "#TEXT", 0]);
    await p.click("Confirm this channel");
    t("Confirm sends the pending id, the opaque channel key and the language; then the panel shows connected and tells the screens", [picks, /YouTube connected\. Posting is on for this channel/.test(ytCard(p).textContent), p.mode.youtubeConnected, p.mode.anyConnected, p.events.includes("apex:socialconnected")], [[{ pending: PENDING, channel: "a".repeat(24), language: "en" }], true, true, true, true]);
    // cancel
    const p2 = panel("?portal=1&lang=en&social_youtube=" + PENDING, serverOf(META_OFF, YT_OFF, (c) => {
        if (c.path === "/youtube/channels") { return { status: 200, body: { channels: [{ key: "b".repeat(24), title: "My Channel", handle: "" }] } }; }
        if (c.path === "/youtube/pick") { picks.push(c.body); return { status: 200, body: { canceled: true, revoked: true } }; }
        return null;
    }));
    await p2.boot(); await p2.click("Cancel");
    t("Cancel on the confirmation step tells the Worker to take the permission back, and the panel says nothing was connected", [picks[picks.length - 1], /Canceled\. Nothing was connected and the permission was taken back at Google\./.test(ytCard(p2).textContent), p2.mode.youtubeConnected], [{ pending: PENDING, cancel: true }, true, false]);
    // S4: the Worker could not (or must not) revoke: the panel does NOT claim the permission was taken back, and says where to remove Apex
    const p2b = panel("?portal=1&lang=en&social_youtube=" + PENDING, serverOf(META_OFF, YT_OFF, (c) => {
        if (c.path === "/youtube/channels") { return { status: 200, body: { channels: [{ key: "b".repeat(24), title: "My Channel", handle: "" }] } }; }
        if (c.path === "/youtube/pick") { return { status: 200, body: { canceled: true, revoked: false } }; }
        return null;
    }));
    await p2b.boot(); await p2b.click("Cancel");
    t("S4 Cancel when the permission was NOT taken back: the panel does not say it was; it says Apex kept nothing and where to remove Apex at Google", [/taken back at Google/.test(ytCard(p2b).textContent), /Canceled\. Nothing was connected and Apex kept nothing\. If your Google Account still lists Apex, remove the access with "Remove access at Google", just below\./.test(ytCard(p2b).textContent), ytCard(p2b).all().filter((n) => n.tagName === "A" && n.attrs.href === "https://security.google.com/settings/security/permissions").length], [false, true, 1]);
    const p2c = panel("?portal=1&lang=en&social_youtube=" + PENDING, serverOf(META_OFF, YT_OFF, (c) => {
        if (c.path === "/youtube/channels") { return { status: 200, body: { channels: [{ key: "b".repeat(24), title: "My Channel", handle: "" }] } }; }
        if (c.path === "/youtube/pick") { return { status: 409, body: { error_en: "This channel is already connected to another Apex account.", error_pt: "Este canal já está conectado a outra conta do Apex.", revoked: false } }; }
        return null;
    }));
    await p2c.boot(); await p2c.click("Confirm this channel");
    t("S4 a refused confirmation whose permission was not taken back shows the Worker's words AND where to remove Apex at Google", /This channel is already connected to another Apex account\. If your Google Account still lists Apex, remove the access with "Remove access at Google", just below\./.test(ytCard(p2c).textContent), true);
    // an expired pending record
    const p3 = panel("?portal=1&lang=en&social_youtube=" + PENDING, serverOf(META_OFF, YT_OFF, (c) => (c.path === "/youtube/channels" ? { status: 410, body: { error_en: "This connection expired. Start again.", error_pt: "Esta conexão expirou. Comece de novo." } } : null)));
    await p3.boot();
    t("an expired confirmation shows the Worker's plain words and the Connect button again", [/This connection expired\. Start again\./.test(ytCard(p3).textContent), p3.buttons().some((b) => b.textContent === "Connect YouTube")], [true, true]);
}
// 3. the words Google's screen can come back with
{
    const out = {};
    for (const word of ["denied", "expired", "failed", "scopes", "nochannel"]) {
        const en = panel("?portal=1&lang=en&social_youtube=" + word, serverOf(META_OFF, YT_OFF)); await en.boot();
        const pt = panel("?portal=1&lang=pt&social_youtube=" + word, serverOf(META_OFF, YT_OFF), { lang: "pt" }); await pt.boot();
        const e = ytCard(en).all().find((n) => n.classList.contains("is-error")), q = ytCard(pt).all().find((n) => n.classList.contains("is-error"));
        out[word] = [!!e && e.textContent.length > 20, !!q && q.textContent.length > 20, !!e && !!q && e.textContent !== q.textContent, en.calls.some((c) => c.path === "/youtube/channels")];
    }
    t("denied, expired, failed, a permission unticked and no channel each show plain words in English and in Portuguese, and ask the Worker for no channel", out, { denied: [true, true, true, false], expired: [true, true, true, false], failed: [true, true, true, false], scopes: [true, true, true, false], nochannel: [true, true, true, false] });
    const junk = panel("?portal=1&lang=en&social_youtube=%3Cscript%3E", serverOf(META_OFF, YT_OFF)); await junk.boot();
    t("a junk word in the address is ignored", [ytCard(junk).all().filter((n) => n.classList.contains("is-error")).length, junk.calls.some((c) => c.path === "/youtube/channels")], [0, false]);
}
// 4. connected, Disconnect with the in page confirmation
{
    const sent = [];
    let on = true;
    const p = panel("?portal=1&lang=en", serverOf(META_ON, () => (on ? ytOn() : YT_OFF), (c) => {
        if (c.path === "/youtube/disconnect") { sent.push(c.body); on = false; return { status: 200, body: { disconnected: true, revoked: true, counts: {}, note_en: "Apex took back its permission at Google and deleted everything it stored for your YouTube channel. Videos already published stay on your channel.", note_pt: "x" } }; }
        return null;
    }));
    await p.boot();
    const card = ytCard(p), who = card.children[0];
    t("connected (changed 2027-01-01: one compact line, no heading, no long on lines): the channel name as text, no on lines and no posting is on paragraph", [who.textContent, who.children.length, FEATURES.map((f) => card.textContent.includes(f.en + ": on")), /Posting is on for this channel/.test(card.textContent), card.all().filter((n) => n.tagName === "IMG" || n.tagName === "SCRIPT").length, card.textContent.includes("YouTube connection")], ["YouTube: " + EVIL + " (@client.chan) - connected", 1, [false, false, false], false, 0, false]);
    t("connected: both flags, and Facebook and Instagram keep their own", [p.mode.connected, p.mode.youtubeConnected, p.mode.anyConnected], [true, true, true]);
    await p.click("Disconnect YouTube");
    t("Disconnect first asks in the page, repeating what will be deleted and that published videos stay; nothing is sent yet", [/Disconnect and delete\? Apex takes back its permission at Google and deletes now the channel's numbers, the reports, the video list, the scheduled videos and the uploaded video files no other post uses\. Videos already published stay on your channel\./.test(ytCard(p).textContent), /Google security settings page/.test(ytCard(p).textContent), p.buttons().map((b) => b.textContent).filter((x) => /disconnect and delete|Keep it connected/.test(x)), sent.length], [true, true, ["Yes, disconnect and delete", "Keep it connected"], 0]);
    const keepBtn = ytCard(p).all().filter((n) => n.tagName === "BUTTON" && n.textContent === "Keep it connected")[0];
    (keepBtn.listeners.click || []).forEach((f) => f({})); await flush();
    t("Keep it connected sends nothing and closes the question", [sent.length, /Disconnect and delete\?/.test(ytCard(p).textContent)], [0, false]);
    await p.click("Disconnect YouTube");
    const yes = ytCard(p).all().filter((n) => n.tagName === "BUTTON" && n.textContent === "Yes, disconnect and delete")[0];
    (yes.listeners.click || []).forEach((f) => f({})); await flush();
    t("Yes, disconnect and delete sends the confirmation, shows the Worker's note and the not connected state", [sent, /Videos already published stay on your channel\./.test(ytCard(p).textContent), p.mode.youtubeConnected, p.mode.connected, p.buttons().some((b) => b.textContent === "Connect YouTube")], [[{ confirm: true }], true, false, true, true]);
    // S4: the numbers screen and the calendar reload themselves right after a Disconnect. The note must still be there.
    const again = panel("?portal=1&lang=en", serverOf(META_ON, YT_OFF), { session: p.kept, clock: p.clock });
    await again.boot();
    t("S4 the Disconnect note survives the screen's own reload (kept for this tab only, shown once)", [/Apex took back its permission at Google and deleted everything it stored for your YouTube channel\./.test(ytCard(again).textContent), Object.keys(again.kept).length], [true, 0]);
    const third = panel("?portal=1&lang=en", serverOf(META_ON, YT_OFF), { session: again.kept, clock: again.clock });
    await third.boot();
    t("S4 and it is not shown a second time", /took back its permission/.test(ytCard(third).textContent), false);
    // Google could not be reached: the Worker's own truthful note is shown as a warning, and it survives too
    const slow = panel("?portal=1&lang=en", serverOf(META_ON, ytOn(), (c) => (c.path === "/youtube/disconnect" ? { status: 200, body: { disconnected: true, revoked: false, note_en: "Apex deleted everything it stored for your YouTube channel. Google has not confirmed yet that Apex's permission was taken back: Apex will keep trying for 7 days.", note_pt: "x" } } : null)));
    await slow.boot(); await slow.click("Disconnect YouTube");
    const yes2 = ytCard(slow).all().filter((n) => n.tagName === "BUTTON" && n.textContent === "Yes, disconnect and delete")[0];
    (yes2.listeners.click || []).forEach((f) => f({})); await flush();
    const slowAgain = panel("?portal=1&lang=en", serverOf(META_ON, YT_OFF), { session: slow.kept, clock: slow.clock });
    await slowAgain.boot();
    const warn = ytCard(slowAgain).all().find((n) => n.classList.contains("is-error"));
    t("S4 when Google has not confirmed, the note says so (never 'took back'), is drawn as a warning, and survives the reload", [!!warn && /Google has not confirmed yet/.test(warn.textContent), /took back its permission/.test(ytCard(slowAgain).textContent)], [true, false]);
    const stale = panel("?portal=1&lang=en", serverOf(META_ON, YT_OFF), { session: { apex_youtube_note: JSON.stringify({ msg: "YouTube connected.", bad: false, at: 1000000 }) }, clock: { ms: 1000000 + 60000 } });
    await stale.boot();
    t("S4 a note older than the reload that follows at once is dropped, not shown later", [/YouTube connected\./.test(ytCard(stale).textContent), Object.keys(stale.kept).length], [false, 0]);
}
// 5. needs reconnect
{
    const p = panel("?portal=1&lang=en", serverOf(META_OFF, ytOn("needs_reconnect")));
    await p.boot();
    t("needs reconnect: plain words that numbers and uploads are stopped, a Reconnect button, and Disconnect stays", [/Google asks you to connect again\. This channel's numbers and uploads are stopped until then\./.test(ytCard(p).textContent), p.buttons().map((b) => b.textContent).filter((x) => /Reconnect|Disconnect YouTube/.test(x))], [true, ["Reconnect", "Disconnect YouTube"]]);
    const pt = panel("?portal=1&lang=pt", serverOf(META_OFF, ytOn()), { lang: "pt" });
    await pt.boot();
    t("in Portuguese, with accents (changed 2027-01-01: the compact connected line replaces the heading and the posting paragraph)", [/^YouTube: .* - conectado$/.test(ytCard(pt).children[0].textContent), /conectado/.test(ytCard(pt).textContent), /A postagem está ligada para este canal\./.test(ytCard(pt).textContent), pt.buttons().some((b) => b.textContent === "Desconectar o YouTube")], [true, true, false, true]);
}
// 6. the file itself
{
    const src = read("social-client-mode.js");
    const ytPart = src.slice(src.indexOf("// ---- the YouTube section of the same panel"));
    const pairs = Array.from(ytPart.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g)).concat(Array.from(ytPart.matchAll(/\[\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\]/g)));
    t("every sentence of the YouTube section exists in Portuguese and English (" + pairs.length + " pairs), and the Portuguese carries its accents", [pairs.length > 35, pairs.filter((p) => !p[1].trim() || !p[2].trim()).length, /\b(nao|conexao|voce|permissao|numeros|videos|analises|relatorios|configuracoes|seguranca|pagina|postagem esta|ja publicados)\b/i.test(pairs.map((p) => p[1]).join(" "))], [true, 0, false]);
    t("no pop up, no HTML writing, nothing stored in the browser but the section's own last message for this tab (never a key or a code), nothing loaded from outside, and only the opaque return code ever goes in an address", [/(^|[^A-Za-z0-9_.])(confirm|alert|prompt)\s*\(/.test(ytPart.replace(/\/\/.*$/gm, "")), /innerHTML|insertAdjacentHTML|document\.write|outerHTML/.test(src), /localStorage\.setItem\((?!k, JSON\.stringify\(\{ fb: sel\.fb)/.test(src) || (src.match(/sessionStorage\.(setItem|getItem|removeItem)\(YT_NOTE_KEY/g) || []).length !== (src.match(/sessionStorage/g) || []).length, (ytPart.match(/encodeURIComponent\(/g) || []).length, /encodeURIComponent\(ytBack\)/.test(ytPart), /r\.body\.url\.indexOf\("https:\/\/accounts\.google\.com\/"\) !== 0/.test(ytPart)], [false, false, false, 1, true, true]);
    t("the panel copies none of Google's consent screen and holds no Google address but the links the policies ask for", (ytPart.match(/https:\/\/[^"' )]+/g) || []).sort(), ["https://accounts.google.com/", "https://policies.google.com/privacy", "https://security.google.com/settings/security/permissions", "https://www.youtube.com/t/terms"]);
    t("no new colour, font or fixed inline style in the setting file", [/#[0-9a-fA-F]{3,8}\b/.test(ytPart), /\.style\.|style=|font-family/.test(src)], [false, false]);
    const portal = read("portal.html");
    t("the portal takes the one word out of the address at once and hands it to the numbers tab only", [/var socialYoutubeBack = \(function\(\) \{\s*var m = \/\[\?&\]social_youtube=\(\[A-Za-z0-9-\]\{1,40\}\)\(\?:&\|\$\)\/\.exec/.test(portal), /if \(socialYoutubeBack && tab === "socialstats"\) \{ src \+= "&social_youtube=" \+ encodeURIComponent\(socialYoutubeBack\); socialYoutubeBack = ""; \}/.test(portal), /if \(socialYoutubeBack && !deepTab && portalTabEnabled\(portalTabByKey\("socialstats"\)\)\) \{ deepTab = "socialstats"; \}/.test(portal)], [true, true, true]);
    const stamps = ["social.html", "social-calendar.html", "social-inbox.html"].map((f) => (read(f).match(/social-client-mode\.js\?v=(\d+)/) || [])[1]);
    t("the three screens load the setting file with ONE version stamp, newer than the one before this build", [new Set(stamps).size, Number(stamps[0]) > 1798747200], [1, true]);
}

// ---- the numbers screen (social.html) in CLIENT mode ---------------------------------------------------------------------
{
    const src = read("social.html");
    const fn = (name) => { const a = src.indexOf("    function " + name + "("); let depth = 0, i = src.indexOf("{", a); for (; i < src.length; i++) { if (src[i] === "{") { depth++; } else if (src[i] === "}") { depth--; if (!depth) { break; } } } return src.slice(a, i + 1); };
    const run = (clientMode, lang) => {
        const ctx = vm.createContext({ CLIENT_MODE: clientMode, t: (pt, en) => (lang === "pt" ? pt : en), dayName: (d) => d, ytList: (numbers) => "[" + Object.keys(numbers).join(",") + "]", YT_LABELS: {} });
        vm.runInContext(fn("ytPeriodHtml"), ctx);
        return ctx;
    };
    const c = run(true, "en"), s = run(false, "en"), p = run(true, "pt");
    const yt = { network: "youtube", youtube: { linked: true, period: null, videos: [] } };
    t("a new channel with no reports yet shows a plain line (numbers appear after YouTube reports them), in both languages", [/YouTube has not given the reports yet\. They arrive 2 or 3 days late\./.test(c.ytPeriodHtml(yt)), /O YouTube ainda não deu os relatórios\./.test(p.ytPeriodHtml(yt))], [true, true]);
    t("once YouTube reports, the client's card shows YouTube's own numbers for the period (the analytics permission)", /From YouTube, 2026-12-01 to 2026-12-28\..*\[views,estimatedMinutesWatched\]/.test(c.ytPeriodHtml({ network: "youtube", youtube: { linked: true, period: { from: "2026-12-01", to: "2026-12-28", numbers: { views: 5, estimatedMinutesWatched: 9 } }, videos: [] } })), true);
    t("changed 2027-01-01: the stale line YouTube: not connected, Use the Connect YouTube button in the connection panel above is gone from the numbers screen (English and Portuguese), and nothing draws ytNotConnected", [/connection panel above/.test(src), /painel de conexão acima/.test(src), /ytNotConnected/.test(src.replace(/\/\/ CLIENT mode: no[^\n]*/g, "")), /clientYoutubeNoteHtml/.test(src)], [false, false, false, false]);
    t("in CLIENT mode (grid line changed 2027-01-01: no stale YouTube note after the cards) the card of the client's own channel draws YouTube's period numbers and its videos, and never the staff connect, the hand numbers or Our notes", [/if \(CLIENT_MODE\) \{ return h \+ '<\/div>' \+ \(c\.network === "youtube" \? ytPeriodHtml\(c\) : ""\) \+ postsHtml\(c\) \+ '<\/article>'; \}/.test(src), /if \(c\.network === "youtube"\) \{ return ytVideosHtml\(c\); \}/.test(src), /grid\.innerHTML = channels\.map\(cardHtml\)\.join\(""\);/.test(src)], [true, true, true]);
    t("the numbers screen and the calendar start once Facebook and Instagram OR the client's YouTube channel is connected; the inbox still needs Facebook and Instagram", [/if \(!started && \(window\.SocialMode\.connected \|\| window\.SocialMode\.youtubeConnected\)\) \{ started = true; pageReady\(\); \}/.test(src), /if \(!started && \(window\.SocialMode\.connected \|\| window\.SocialMode\.youtubeConnected\)\) \{ started = true; pageReady\(\); \}/.test(read("social-calendar.html")), /if \(!started && window\.SocialMode\.connected\) \{ started = true; pageReady\(\); \}/.test(read("social-inbox.html"))], [true, true, true]);
    t("the client numbers screen never calls a staff YouTube route (the staff connect buttons are not drawn in CLIENT mode)", [/youtubeHtml\(c\) \+ ytPeriodHtml\(c\) \+ notesHtml\(c\)/.test(src), (src.match(/\+ youtubeHtml\(c\)/g) || []).length], [true, 1]);
}

// ---- the post calendar (social-calendar.html) in CLIENT mode ---------------------------------------------------------------
const CLIENT_ACCOUNTS = [
    { id: "test-client-temp-001-instagram", network: "instagram", language: "en", name: "clienttest", handle: "clienttest", health: "ok", posting_enabled: true, daily_cap: 10 },
    { id: "test-client-temp-001-facebook", network: "facebook", language: "en", name: "Client Page", handle: "", health: "ok", posting_enabled: true, daily_cap: 10 }
];
const YT_ACCOUNT = { id: "test-client-temp-001-youtube", network: "youtube", language: "en", name: EVIL, handle: "client.chan", state: "connected", health: "ok", can_post: true, posting_enabled: true, daily_cap: 10 };
const SOCIAL_MODE = { client: true, staff: false, prefix: "/api/portal/social", path: (p) => p, token: () => "portal-session", connected: true, youtubeConnected: true };
const NOWMS = Date.parse("2026-12-29T20:46:00Z");
const lbox = (h, l) => h.doc.byId.sheetBody.querySelector('.lang-box[data-lang="' + l + '"]');
{
    const store = { items: [], media: [], extra: { accounts: CLIENT_ACCOUNTS, youtube_accounts: [YT_ACCOUNT], youtube_plans: [], youtube_ready: true } };
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS, globals: { SocialMode: SOCIAL_MODE } });
    await h.start(); await h.click(h.doc.byId.newPostBtn);
    const chip = lbox(h, "en").querySelector('.achip[data-chan="yt"]');
    t("CLIENT mode: the client's own YouTube channel is a posting account in the New post window, in the language it was connected in, and its name is text only", [!!chip, chip.disabled, chip.title, lbox(h, "pt").querySelector('.achip[data-chan="yt"]'), h.all("img").filter((n) => /onerror/.test(JSON.stringify(n.attrs))).length], [true, false, EVIL, null, 0]);
    await h.click(chip);
    const box = lbox(h, "en");
    t("choosing it opens the existing YouTube video form: title, who can see it, and the AI generated mark", [!!box.querySelector(".np-yt-title"), !!box.querySelector(".np-yt-privacy"), box.querySelector(".np-yt-privacy").children.map((o) => o.value), /AI|IA/.test(h.text(box))], [true, true, ["public", "unlisted", "private"], true]);
    t("the staff only tools are not drawn for a client: no It went out, no Duplicate, no staff YouTube reconnect", [h.byText("It went out").length, h.byText("Duplicate").length, h.byText("Reconnect YouTube to allow posting").length], [0, 0, 0]);
    const acct = h.doc.byId.acctGrid;
    t("the accounts list shows the YouTube channel with its Posting is on box, like every other account", [h.text(acct).includes(EVIL), acct.querySelectorAll("input").filter((i) => i.type === "checkbox").map((i) => i.checked)], [true, [true, true, true]]);
    t("the page ran without an error and called only posting routes", [h.errors, Array.from(new Set(h.calls.map((c) => c.path))).filter((p) => /youtube/.test(p))], [[], []]);
}
{   // the channel needs a reconnect: the client is pointed to the Connect panel, never to the staff connect
    const store = { items: [], media: [], extra: { accounts: CLIENT_ACCOUNTS, youtube_accounts: [Object.assign({}, YT_ACCOUNT, { health: "needs_reconnect", can_post: false })], youtube_plans: [], youtube_ready: true, needs_you: undefined } };
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS, globals: { SocialMode: SOCIAL_MODE } });
    await h.start();
    t("a channel that needs a reconnect points the client to the Connect panel; there is no button that calls the staff connect", [/Use Reconnect in the connection panel above\./.test(h.text(h.doc.byId.acctGrid)), h.byText("Reconnect YouTube to allow posting").length, h.calls.filter((c) => /youtube\/start/.test(c.path)).length], [true, 0, 0]);
}
{   // no channel connected
    const store = { items: [], media: [], extra: { accounts: CLIENT_ACCOUNTS, youtube_accounts: [], youtube_plans: [], youtube_ready: true } };
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS, globals: { SocialMode: SOCIAL_MODE } });
    await h.start(); await h.click(h.doc.byId.newPostBtn);
    t("with no channel connected the window draws no YouTube pill, only one plain Not connected line that points to the Connect panel", [h.doc.byId.sheetBody.querySelectorAll('.achip[data-chan="yt"]').length, h.doc.byId.sheetBody.querySelectorAll(".np-yt-none").map((n) => n.textContent)], [0, ["YouTube: not connected. Check YouTube in the connection panel above if you have a channel."]]);
}
{   // staff: exactly as before
    const store = { items: [], media: [], extra: { youtube_accounts: [{ id: "apex-youtube-en", language: "en", name: "Apex YT", state: "connected", health: "needs_upload_permission", network: "youtube" }], youtube_plans: [], youtube_ready: true } };
    const h = makeHarness({ server: fakeWorker(store), now: NOWMS });
    await h.start(); await h.click(h.doc.byId.newPostBtn);
    t("staff mode is unchanged: the YouTube pill for both languages' boxes as before, the staff reconnect button is still there, and no client line", [!!lbox(h, "en").querySelector('.achip[data-chan="yt"]'), !!lbox(h, "pt").querySelector('.achip[data-chan="yt"]'), lbox(h, "pt").querySelector('.achip[data-chan="yt"]').disabled, h.byText("Reconnect YouTube to allow posting").length, h.doc.byId.sheetBody.querySelectorAll(".np-yt-none").length, ACCOUNTS.length], [true, true, true, 1, 0, 4]);
}
console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
